# Pompom's install script for Windows (docs/release-plan.md, "The friends preview"; docs/windows-build.md).
#
#   irm @POMPOM_LINE@ | iex
#       install, or update to this release
#   & ([scriptblock]::Create((irm @POMPOM_LINE@))) -Init
#       and then set up a notebook
#   & ([scriptblock]::Create((irm @POMPOM_LINE@))) -Uninstall
#       remove Pompom (never your notes): it stops Pompom first, and removes nothing if it cannot
#
# The address is always https://: PowerShell's irm follows the address as given, so a plain one
# one would let anyone on the way hand you other commands before any check here runs.
#
# What it does, in order, as you (never as an administrator):
#   1. Checks that only you can change the folder Pompom is installed in
#      (%LOCALAPPDATA%\Programs\Pompom) and every folder above it, and that `current.txt` there is
#      a plain file naming one of its versions, before anything is fetched.
#   2. Fetches this release's archive over HTTPS only (every redirect too) into a fresh folder of
#      its own inside that folder.
#   3. Checks it against the SHA-256 written below for this release, before anything is unpacked.
#   4. Refuses any archive entry that would land outside its folder, and any link in it.
#   5. Unpacks into versions\<version>, checks it runs here, and only then writes the version's name into `current.txt`.
#      The version before is kept; older ones are removed, unless they hold notes.
#   6. Writes pompom.cmd beside them, which runs the current version, and puts that folder on your
#      PATH; says how to get Git for Windows if it is missing or too old for history.
#   7. Runs `pompom init` only if asked.
#
# Nothing here touches your notes, Pompom's records or your saved credentials, and nothing is sent
# anywhere but the request for the archive. Unsigned for now: Windows may ask before it runs.

param(
  [switch]$Init,
  [switch]$NoInit,
  [switch]$NoOpen,
  [switch]$Uninstall,
  [switch]$Rollback,
  [switch]$Help
)

# Everything below runs in a scope of its own, so `irm | iex`, which runs a script in your own
# PowerShell, leaves your window as it was: no strict mode, settings, functions or variables left.
& {
Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Filled in for each build by scripts/install/stamp.ts. A copy with these still in their @ form is
# a template and refuses to install.
$Version = '@POMPOM_VERSION@'
$Source = '@POMPOM_SOURCE@'
# A public release fetches from its own GitHub release, in this repository; a friends' build from
# $Source. One of the two is empty. $Line is the address the install line fetches this script from.
$Repo = '@POMPOM_REPO@'
$Line = '@POMPOM_LINE@'
$Sha256Win32X64 = '@POMPOM_SHA256_WIN32_X64@'

# Where Pompom looks for Git for Windows (core's GIT_KEYS and gitDirs, never the PATH), and the
# version its history needs (core's MIN_GIT).
$GitKeys = @('HKLM:\SOFTWARE\GitForWindows', 'HKCU:\Software\GitForWindows')
$GitMinMajor = 2; $GitMinMinor = 41
$GitInstall = 'winget install --id Git.Git -e --source winget'

# How long the install waits for search by meaning's optional question (seconds).
$MeaningDeadline = 20
# Whether someone could be at the console to answer (a test sets it, since its own runner may have no desktop).
$Interactive = [Environment]::UserInteractive
$TestSource = ''; $TestFetch = ''; $TestAnswer = ''
# >>> test only: the release build removes everything from here to the matching line, and refuses
# to make a script that still names these variables.
# POMPOM_INSTALL_TEST_SOURCE: a folder holding the archive, or an http:// address serving it, used
# in place of the link when testing a bundle built on this computer. POMPOM_INSTALL_TEST_ANSWER
# (yes or no) answers every question.
if ($env:POMPOM_INSTALL_TEST_SOURCE) {
  $TestSource = $env:POMPOM_INSTALL_TEST_SOURCE
  [Console]::Error.WriteLine("TEST ONLY: installing from $TestSource, not from the link.")
}
# POMPOM_INSTALL_TEST_FETCH: the same kinds of place, replacing only where the archive is fetched
# from, so every other step (the checks, the update setting) runs as it will for a real install.
if ($env:POMPOM_INSTALL_TEST_FETCH) {
  if ($TestSource) { throw 'Give POMPOM_INSTALL_TEST_SOURCE or POMPOM_INSTALL_TEST_FETCH, not both.' }
  $TestFetch = $env:POMPOM_INSTALL_TEST_FETCH
  [Console]::Error.WriteLine("TEST ONLY: fetching the archive from $TestFetch.")
}
if ($env:POMPOM_INSTALL_TEST_ANSWER) { $TestAnswer = $env:POMPOM_INSTALL_TEST_ANSWER }
# POMPOM_INSTALL_TEST_MEANING_DEADLINE shortens the wait for a pompom that never answers.
if ($env:POMPOM_INSTALL_TEST_MEANING_DEADLINE) { $MeaningDeadline = [int]$env:POMPOM_INSTALL_TEST_MEANING_DEADLINE }
function Get-TestArchive([string]$Name, [string]$To) {
  $From = if ($TestSource) { $TestSource } else { $TestFetch }
  if ($From -match '^[A-Za-z]:\\') { Copy-Item -LiteralPath (Join-Path $From $Name) -Destination $To; return }
  if ($From -like 'http://*') { Invoke-WebRequest -UseBasicParsing -Uri "$From/$Name" -OutFile $To; return }
  Stop-Install 'the test source must be a folder or an http:// address.'
}
# <<< test only

$NotDone = 'Pompom was not installed'
function Say([string]$Text) { Write-Host (Wrap $Text (Get-Width)) }
function Stop-Install([string]$Why) {
  [Console]::Error.WriteLine("${NotDone}: $Why")
  throw "${NotDone}: $Why"
}

# A yes or no from the user at the console. With nobody to ask, the answer is no.
function Ask([string]$Question) {
  if ($TestAnswer) { Say "$Question [y/N] $TestAnswer"; return $TestAnswer -eq 'yes' }
  if (-not [Environment]::UserInteractive) { return $false }
  try { $a = Read-Host (Wrap "$Question [y/N]" (Get-Width)) } catch { return $false }
  return $a -match '^(y|yes)$'
}
# For the usual answer, where Return alone says yes, as install.sh's ask_yes. With nobody to ask, the
# answer is still no: input that is not a keyboard can end at once, which reads as a bare Return.
function AskYes([string]$Question) {
  if (-not $TestAnswer -and [Console]::IsInputRedirected) { return $false }
  # A key pressed while Pompom was downloading is not the answer.
  if (-not $TestAnswer) { try { $Host.UI.RawUI.FlushInputBuffer() } catch { } }
  return (AskKept $Question) -eq 'yes'
}
# For an answer that is kept (search by meaning's file): Return alone says yes. 'yes', 'no', or
# $null when nobody could be asked (no desktop, -NonInteractive, input closed), so a failure to ask
# is never kept as a no (Codex, step 8).
function AskKept([string]$Question) {
  if ($TestAnswer) {
    Say "$Question [Y/n] $TestAnswer"
    if ($TestAnswer -eq 'yes') { return 'yes' } else { return 'no' }
  }
  if (-not $Interactive) { return $null }
  try { $a = Read-Host (Wrap "$Question [Y/n]" (Get-Width)) } catch { return $null }
  if ($null -eq $a) { return $null }
  if ($a -match '^(|y|yes)$') { return 'yes' } else { return 'no' }
}
# Lines as wide as this window at most, broken between words, as install.sh's wrapped: a line to copy
# (set in by two spaces, with a quotation mark, an option or a path) stays whole, and pompom with its
# command. 0 is no window.
function Get-Width {
  if ([Console]::IsOutputRedirected) { return 0 }
  try { return [int]$Host.UI.RawUI.WindowSize.Width - 1 } catch { return 0 }
}
function Wrap([string]$Text, [int]$Width) {
  if ($Width -lt 20) { return $Text }
  $lines = foreach ($whole in ($Text -split "`n")) {
    if ($whole.Length -le $Width -or $whole -match '^  |"| -\w| --|(^| )([A-Za-z]:\\|~?/)') { $whole; continue }
    $line = ''
    foreach ($word in ($whole -split ' +')) {
      if (-not $line) { $line = $word }
      elseif ($line -cmatch '(^| )pompom$' -or $line.Length + 1 + $word.Length -le $Width) { $line += " $word" }
      else { $line; $line = $word }
    }
    $line
  }
  return ($lines -join "`n")
}
# Runs the launcher for at most $Seconds: its output (at most 64 KB), or $null when it failed or took
# too long, and then it is stopped with everything it started (the batch file and its Node), so an
# optional step never holds the install up.
function Invoke-LauncherWithin([int]$Seconds, [string[]]$Arguments) {
  $out = [IO.Path]::GetTempFileName()
  $err = "$out.err"
  try {
    $p = Start-Process -FilePath $Launcher -ArgumentList $Arguments -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
    $null = $p.Handle
    # Looked at four times a second: past the deadline, or past 64 KB of output or errors, it is
    # stopped with everything it started, so it neither holds the install up nor fills the disk.
    $until = [DateTime]::UtcNow.AddSeconds($Seconds)
    while (-not $p.WaitForExit(250)) {
      $big = (Get-Item -LiteralPath $out).Length + $(if (Test-Path -LiteralPath $err) { (Get-Item -LiteralPath $err).Length } else { 0 })
      if ([DateTime]::UtcNow -ge $until -or $big -gt 65536) {
        & taskkill.exe /PID $p.Id /T /F *> $null
        if (-not $p.WaitForExit(5000)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
        return $null
      }
    }
    $p.WaitForExit()
    if ($p.ExitCode -ne 0) { return $null }
    $f = [IO.File]::OpenRead($out)
    try {
      $buf = New-Object byte[] 65536
      $n = $f.Read($buf, 0, $buf.Length)
    } finally { $f.Dispose() }
    return [Text.Encoding]::UTF8.GetString($buf, 0, $n)
  } catch { return $null } finally {
    Remove-Item -LiteralPath $out, $err -Force -ErrorAction SilentlyContinue
  }
}

if ($Help) {
  Say "Install or update Pompom $Version for you alone, in %LOCALAPPDATA%\Programs\Pompom."
  Say ''
  Say '  install.ps1               install, or update to this version'
  Say '  install.ps1 -Init         and then set up your notebook (pompom init)'
  Say '  install.ps1 -NoOpen       after an update, leave Pompom closed (it opens by default)'
  Say '  install.ps1 -Uninstall    remove Pompom; your notes and records are kept'
  Say '  install.ps1 -Rollback     go back to this version when a newer one is installed'
  Say ''
  Say 'Fetched in one line, always over HTTPS:'
  Say "  irm $Line | iex"
  return
}
if ($Uninstall) { $NotDone = 'Pompom was not removed' }

# ---------------------------------------------------------------------------------------------
# Where things are, and who may change them

if ([Environment]::OSVersion.Platform -ne 'Win32NT') { Stop-Install 'this script is for Windows. On a Mac, use Homebrew; on Linux, install.sh.' }
if (-not [Environment]::Is64BitOperatingSystem -or $env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') {
  Stop-Install 'Pompom is built for 64-bit Windows on Intel or AMD processors (x64) for now.'
}
$Me = [Security.Principal.WindowsIdentity]::GetCurrent()
if (([Security.Principal.WindowsPrincipal]$Me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Stop-Install 'run this as yourself, not as an administrator: Pompom is installed for one person. Open PowerShell from the Start menu without "Run as administrator".'
}
$MySid = $Me.User.Value

$Local = [Environment]::GetFolderPath('LocalApplicationData')
if (-not $Local -or $Local -notmatch '^[A-Za-z]:\\') { Stop-Install "your local application data folder is not a full path: $Local" }
$Programs = Join-Path $Local 'Programs'
$Root = Join-Path $Programs 'Pompom'
$Versions = Join-Path $Root 'versions'
# `current.txt` names the version that runs: one line, the folder's name under versions\. It is a
# file and not a folder link because Windows 11 refuses to follow a link a standard user made ("untrusted
# mount point"). `$Current` is the link older installs (alpha.17) made; it is read, converted and removed.
$Pointer = Join-Path $Root 'current.txt'
$Current = Join-Path $Root 'current'
$Launcher = Join-Path $Root 'pompom.cmd'
# Pompom's own records for this computer (core's machineDir): never the install's folder.
$Records = Join-Path $Local 'Pompom'

# Accounts that may hold any right: the system, administrators, Windows' installer.
$Trusted = @('S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
# Rights that change what is in a folder, the folder itself or its access (core's aclWho).
$Changes = 0x40 -bor 0x10000 -bor 0x40000 -bor 0x80000 -bor 0x10000000

# Who a SID is, in plain words (core's said): never the SID itself, which means nothing to a person.
$Known = @{
  'S-1-1-0' = 'everyone (Everyone)'
  'S-1-5-11' = 'every account that can sign in (Authenticated Users)'
  'S-1-5-32-545' = 'every user of this computer (Users)'
  'S-1-5-4' = 'anyone signed in at this computer (INTERACTIVE)'
  'S-1-5-7' = 'anyone, without an account (ANONYMOUS LOGON)'
  'S-1-5-32-546' = 'guests (Guests)'
  'S-1-5-2' = 'anyone over the network (NETWORK)'
}
function Get-Said([string]$Sid) {
  if ($Known.ContainsKey($Sid)) { return $Known[$Sid] }
  return 'another account on this computer'
}

# Who else may change a folder (its owner, or an entry letting someone change it), or $null. With
# -Own, anyone let in at all counts, and so does an entry for what is made inside it later (a file
# made there takes it): Pompom's own folder is yours alone. CREATOR OWNER there is whoever makes
# something inside: you.
function Get-OthersWho([string]$Path, [switch]$Own) {
  $acl = Get-Acl -LiteralPath $Path
  $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  if ($owner -ne $MySid -and $Trusted -notcontains $owner) { return "its owner, $(Get-Said $owner)" }
  foreach ($r in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    $sid = [string]$r.IdentityReference.Value
    if ([string]$r.AccessControlType -ne 'Allow') { continue }
    $forItself = -not ([int]$r.PropagationFlags -band 2)
    $forNew = ([int]$r.InheritanceFlags -band 3) -ne 0
    if ($Own) {
      if ((-not $forItself -and -not $forNew) -or $sid -eq 'S-1-3-0') { continue }
    } elseif (-not $forItself) { continue }
    if ($sid -eq $MySid -or $Trusted -contains $sid -or ($sid -eq 'S-1-3-4' -and $owner -eq $MySid)) { continue }
    # An app package or capability (S-1-15-2-..., S-1-15-3-...) lets in only a sandboxed app that
    # passes your own entries too, never another person (core's aclWho; a friend's AppData, 30
    # October 2026, refused the install's folder).
    if ($sid -match '^S-1-15-[23]-') { continue }
    $rights = [int64]([int]$r.FileSystemRights) -band 0xFFFFFFFFL
    $mask = if ($Own) { 0xFFFFFFFFL -bxor 0x100000L } else { [int64]$Changes }
    if ($rights -band $mask) { return (Get-Said $sid) }
  }
  return $null
}

# Every folder from this one up to its drive must be one only you (or the system) can change. A
# folder link on the way is followed, and its target checked too.
function Assert-OnlyYou([string]$Path) {
  $at = $Path
  while ($at) {
    if (Test-Path -LiteralPath $at) {
      $item = Get-Item -LiteralPath $at -Force
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        $target = @($item.Target)[0]
        if ($target) { Assert-OnlyYou ([IO.Path]::GetFullPath($target)) }
      }
      $who = Get-OthersWho $at
      if ($who) {
        Stop-Install "$at can be changed by $who, who could swap what Pompom runs. Remove that entry (the folder's Properties, Security, Advanced), then run this again."
      }
    }
    $up = Split-Path -Parent $at
    if (-not $up -or $up -eq $at) { break }
    $at = $up
  }
}

# Whether a folder holds notes, and so must never be removed: a vault's mark, a git repository
# or a markdown file anywhere in it, in any case. What cannot be looked through counts as notes.
function Test-HoldsNotes([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return $false }
  try {
    # The packages Pompom ships (lib\node_modules) carry README.md files of their own: not notes. A
    # notebook's own marks (pompom.yaml, .git) count wherever they are.
    $own = (Join-Path $Path 'lib\node_modules') + '\'
    $found = Get-ChildItem -LiteralPath $Path -Recurse -Force -ErrorAction Stop |
      Where-Object { $_.Name -ieq 'pompom.yaml' -or $_.Name -ieq '.git' -or ($_.Name -like '*.md' -and -not $_.FullName.StartsWith($own, [StringComparison]::OrdinalIgnoreCase)) } |
      Select-Object -First 1
    return [bool]$found
  } catch { return $true }
}

# A version name as the pointer holds it: never a path.
function Test-VersionName([string]$Name) { return [bool]($Name -match '^[0-9A-Za-z][0-9A-Za-z.-]*$') }

# A version as releases name it (0.1.0, 0.1.0-alpha.31), and whether release $A comes before release
# $B: numbers as numbers, a pre-release before its release, as Pompom's own updater orders them
# (packages/core/src/update/release.ts, compareVersions).
function Test-ReleaseName([string]$Name) { return [bool]($Name -cmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$') }
function Test-ReleaseBefore([string]$A, [string]$B) {
  $relA = @($A.Split('-', 2)); $relB = @($B.Split('-', 2))
  $numA = $relA[0].Split('.'); $numB = $relB[0].Split('.')
  for ($i = 0; $i -lt 3; $i++) {
    $d = [decimal]$numA[$i] - [decimal]$numB[$i]
    if ($d -ne 0) { return $d -lt 0 }
  }
  if ($relA.Count -lt 2) { return $false }
  if ($relB.Count -lt 2) { return $true }
  $preA = @($relA[1].Split('.')); $preB = @($relB[1].Split('.'))
  for ($i = 0; $i -lt [Math]::Max($preA.Count, $preB.Count); $i++) {
    if ($i -ge $preA.Count) { return $true }
    if ($i -ge $preB.Count) { return $false }
    $isNumA = $preA[$i] -match '^\d+$'; $isNumB = $preB[$i] -match '^\d+$'
    if ($isNumA -and $isNumB) { $d = [decimal]$preA[$i] - [decimal]$preB[$i]; if ($d -ne 0) { return $d -lt 0 } }
    elseif ($isNumA -ne $isNumB) { return $isNumA }
    elseif ($preA[$i] -cne $preB[$i]) { return [string]::CompareOrdinal($preA[$i], $preB[$i]) -lt 0 }
  }
  return $false
}

# The legacy link an older install made: the version folder it leads to, or $null (none, or not ours).
function Get-LegacyTarget {
  if (-not (Test-Path -LiteralPath $Current)) { return $null }
  $item = Get-Item -LiteralPath $Current -Force
  if (-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType -ne 'Junction') { return $null }
  $target = [IO.Path]::GetFullPath(@($item.Target)[0])
  if (-not $target.StartsWith("$Versions\", [StringComparison]::OrdinalIgnoreCase)) { return $null }
  return $target
}

# The version folder that runs, as current.txt names it (or, in an older install, as the link leads),
# or $null when none is installed. A pointer that is not a plain file, or names anything but a
# version, is refused: only this script, as you, writes it.
function Get-CurrentFolder {
  if (Test-Path -LiteralPath $Pointer) {
    $item = Get-Item -LiteralPath $Pointer -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      Stop-Install "$Pointer is not a plain file; move it away, then run this again."
    }
    $name = ([IO.File]::ReadAllText($Pointer)).Trim()
    if (-not (Test-VersionName $name)) { Stop-Install "$Pointer does not name a version; remove it, then run this again." }
    return (Join-Path $Versions $name)
  }
  return (Get-LegacyTarget)
}

# `current` (an older install's link) must be the install's own link into versions\, or not there; and
# `current.txt` a plain file naming a version, or not there.
function Assert-CurrentIsOurs {
  if (Test-Path -LiteralPath $Current) {
    if (-not (Get-LegacyTarget)) { Stop-Install "$Current is not the folder link an earlier Pompom made; move it away, then run this again." }
  }
  [void](Get-CurrentFolder)
}

# Make the version run: current.txt written beside the old one and put over it in one step, so it
# always names a whole version. An older install's link is then removed (never followed).
function Set-CurrentFolder([string]$Name) {
  if (-not (Test-VersionName $Name)) { Stop-Install "not a version name: $Name" }
  $tmp = "$Pointer.new"
  [IO.File]::WriteAllText($tmp, "$Name`r`n", (New-Object Text.ASCIIEncoding))
  if (Test-Path -LiteralPath $Pointer) { [IO.File]::Replace($tmp, $Pointer, [Management.Automation.Language.NullString]::Value) } else { [IO.File]::Move($tmp, $Pointer) }
  Clear-Trial
}

# The version installed by hand is not on trial: an earlier trial's counts would otherwise send it back
# to the version before (docs/update-resilience-plan.md, 2.1). The trial's file goes first. Only the
# exact names Pompom makes (a count ends in its login service's name), never yours that begin like one.
function Clear-Trial {
  $trial = Join-Path $Root 'update-trial'
  if (Test-Path -LiteralPath $trial) { Remove-Item -LiteralPath $trial -Force -ErrorAction SilentlyContinue }
  foreach ($f in @(Get-ChildItem -LiteralPath $Root -Force -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^update-(count-[0-9a-f]{16}-pompom-[0-9a-f]{12}|(back|proven)-[0-9a-f]{16})\z' })) {
    Remove-Item -LiteralPath $f.FullName -Force -ErrorAction SilentlyContinue
  }
}

# An older install's link, taken away (never followed) once its login services are set up again (6a).
function Remove-LegacyCurrent {
  if (Test-Path -LiteralPath $Current) { Remove-Junction $Current }
}

# Only you may change what Pompom runs or removes: the install's folder and versions\ (each yours
# alone, none a link), current.txt as this script made it, and the records folder. What is not there is
# skipped, so an install checks it after making the folders and an uninstall before it removes any.
function Assert-InstallFolders {
  foreach ($d in @($Root, $Versions)) {
    if (-not (Test-Path -LiteralPath $d)) { continue }
    # Assert-OnlyYou follows a link on the way; versions\ itself must be a real folder.
    if ($d -eq $Versions -and (Get-Item -LiteralPath $d -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      Stop-Install "$d is a link; move it away, then run this again."
    }
    Assert-OnlyYou $d
    $who = Get-OthersWho $d -Own
    if ($who) { Stop-Install "$d lets $who in; Pompom's folder must be yours alone. Remove that entry, then run this again." }
  }
  Assert-CurrentIsOurs
  foreach ($d in @($Records, (Join-Path $Records 'bin'))) {
    if (-not (Test-Path -LiteralPath $d)) { continue }
    if ((Get-Item -LiteralPath $d -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { Stop-Install "$d is a link; move it away, then run this again." }
    Assert-OnlyYou $d
  }
}

# Remove a folder link without ever touching what it leads to.
function Remove-Junction([string]$Path) {
  if (Test-Path -LiteralPath $Path) { [IO.Directory]::Delete($Path, $false) }
}

# Remove one of Pompom's own folders, unless it holds notes: then it is kept, and said.
$Kept = New-Object Collections.Generic.List[string]
function Remove-Part([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { Remove-Junction $Path; return }
  if ($item.PSIsContainer -and (Test-HoldsNotes $Path)) { $Kept.Add($Path); return }
  if (-not $item.PSIsContainer -and ($item.Name -like '*.md' -or $item.Name -ieq 'pompom.yaml')) { $Kept.Add($Path); return }
  Remove-Item -LiteralPath $Path -Recurse -Force
}

# ---------------------------------------------------------------------------------------------
# Fetching, over HTTPS only

# One file over HTTPS, every redirect followed by hand and refused unless it is HTTPS too.
# A program's exit code alone, its output dropped. Windows PowerShell 5.1 turns a native program's
# stderr, once redirected, into an error that 'Stop' makes fatal (gh writes its progress there), so
# the call runs with 'Continue' in this function's scope; anything that throws counts as a failure.
function Invoke-Quiet([string]$Exe, [string[]]$Arguments) {
  $ErrorActionPreference = 'Continue'
  try {
    $null = & $Exe @Arguments 2>&1
    return $LASTEXITCODE
  } catch { return 1 }
}
# Whether the version in a folder runs here: it says its help within two minutes. One that hangs is
# ended, so it never holds the install lock (Codex). Its output goes nowhere: no window, no pipe.
function Test-Runs([string]$Folder, [int]$Seconds = 120) {
  $p = $null
  $cleared = @{}
  try {
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = Join-Path $Folder 'libexec\node.exe'
    $start.Arguments = '"' + (Join-Path $Folder 'lib\main.js') + '" --help'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    # The command (pompom.cmd) clears these, so this asks under the same conditions. Cleared in this
    # window for the start and put back after: $start.EnvironmentVariables fails in Windows PowerShell
    # where one name is set twice in different cases.
    foreach ($v in @('NODE_OPTIONS', 'NODE_PATH', 'NODE_PRESERVE_SYMLINKS', 'NODE_COMPILE_CACHE', 'NODE_V8_COVERAGE',
        'NODE_REPL_EXTERNAL_MODULE', 'UV_THREADPOOL_SIZE', 'NAPI_RS_NATIVE_LIBRARY_PATH', 'NAPI_RS_ENFORCE_VERSION_CHECK')) {
      $was = [Environment]::GetEnvironmentVariable($v)
      if ($null -ne $was) {
        $cleared[$v] = $was
        [Environment]::SetEnvironmentVariable($v, [NullString]::Value)
      }
    }
    $p = [Diagnostics.Process]::Start($start)
    if ($p.WaitForExit($Seconds * 1000)) { return ($p.ExitCode -eq 0) }
    $p.Kill()
    # Ended before its folder is moved: Windows keeps a running program's files.
    [void]$p.WaitForExit(10000)
    return $false
  } catch { return $false }
  finally {
    foreach ($v in @($cleared.Keys)) { [Environment]::SetEnvironmentVariable($v, $cleared[$v]) }
    if ($p) { $p.Dispose() }
  }
}
function Get-Https([string]$Url, [string]$To) {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  for ($hop = 0; $hop -lt 6; $hop++) {
    if ($Url -notlike 'https://*') { Stop-Install "not fetched over HTTPS: $Url" }
    $req = [Net.HttpWebRequest]::Create($Url)
    $req.AllowAutoRedirect = $false
    $req.UserAgent = 'Pompom-install'
    # A failed request arrives wrapped (a MethodInvocationException): its WebException, if any, is
    # found inside, and only a WebException is asked for its answer.
    $res = $null
    try { $res = $req.GetResponse() } catch {
      $e = $_.Exception
      while ($e -and -not $res) {
        if ($e -is [Net.WebException]) { $res = $e.Response }
        $e = $e.InnerException
      }
      if (-not $res) { Stop-Install "could not fetch $Url." }
    }
    $code = [int]$res.StatusCode
    if ($code -ge 300 -and $code -lt 400) {
      $next = New-Object Uri -ArgumentList ([Uri]$Url), ([string]$res.Headers['Location'])
      $Url = $next.AbsoluteUri
      $res.Close()
      continue
    }
    if ($code -ne 200) { $res.Close(); Stop-Install "could not fetch $Url ($code)." }
    $out = [IO.File]::Open($To, [IO.FileMode]::CreateNew)
    try { $res.GetResponseStream().CopyTo($out) } finally { $out.Close(); $res.Close() }
    return
  }
  Stop-Install "too many redirects fetching the archive."
}

# Each entry inside the bundle's one folder, no `..`, no drive or absolute path, and no link.
function Assert-Entries([string]$Zip, [string]$Top) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $z = [IO.Compression.ZipFile]::OpenRead($Zip)
  try {
    foreach ($e in $z.Entries) {
      $name = $e.FullName
      $pieces = $name -split '[\\/]'
      if (-not $name.StartsWith("$Top/") -or $pieces -contains '..' -or $name -match '[:\\]' -or $name.StartsWith('/')) {
        Stop-Install "the archive holds $name, outside its folder; nothing was changed."
      }
      # A Unix link (made on a Mac or Linux) is marked in the entry's attributes.
      if ((($e.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000) {
        Stop-Install "the archive holds a link, $name; nothing was changed."
      }
    }
  } finally { $z.Dispose() }
}

# ---------------------------------------------------------------------------------------------
# git

function Find-Git {
  foreach ($k in $GitKeys) {
    try {
      $dir = (Get-ItemProperty -LiteralPath $k -Name InstallPath -ErrorAction Stop).InstallPath
      if ($dir -match '^[A-Za-z]:\\' -and (Test-Path -LiteralPath (Join-Path $dir 'cmd\git.exe'))) { return (Join-Path $dir 'cmd\git.exe') }
    } catch {}
  }
  foreach ($dir in @('C:\Program Files\Git', (Join-Path $Programs 'Git'))) {
    if (Test-Path -LiteralPath (Join-Path $dir 'cmd\git.exe')) { return (Join-Path $dir 'cmd\git.exe') }
  }
  return $null
}

# Whether it said anything.
function Show-GitNote {
  $git = Find-Git
  if (-not $git) {
    Say "Pompom works, but keeps no history until Git for Windows is installed: $GitInstall"
    Say 'Then pompom doctor checks it.'
    return $true
  }
  # A git that cannot start, or writes to stderr (5.1 makes that fatal under 'Stop'), never ends an
  # install that is already done.
  $ErrorActionPreference = 'Continue'
  try { $v = & $git --version 2>$null } catch { return $false }
  if ($v -match 'git version (\d+)\.(\d+)') {
    $major = [int]$Matches[1]; $minor = [int]$Matches[2]
    if ($major -lt $GitMinMajor -or ($major -eq $GitMinMajor -and $minor -lt $GitMinMinor)) {
      Say "Pompom works, but keeps no history until git is $GitMinMajor.$GitMinMinor or newer (this one is $major.$minor): $GitInstall"
      return $true
    }
    return $false
  }
  # A git that does not say its version: nothing was said, so init says what it finds.
  return $false
}

# ---------------------------------------------------------------------------------------------
# Removing Pompom: the login service, the versions, the launcher. Never the notes; Pompom's
# records only when you say so.

function Get-SignInValues {
  # A person who never signed in at a desktop has no Run key at all: none of Pompom's values.
  $k = Get-Item -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction SilentlyContinue
  if (-not $k) { return @() }
  return @($k.GetValueNames() | Where-Object { $_ -match '^pompom-[0-9a-f]{12}$' })
}

# Pompom's processes for this person: its Node from the install, and the login service's keepers.
function Get-PompomProcesses {
  $mine = Get-CimInstance Win32_Process | Where-Object {
    ($_.ExecutablePath -and $_.ExecutablePath.StartsWith("$Root\", [StringComparison]::OrdinalIgnoreCase)) -or
    ($_.Name -ieq 'wscript.exe' -and $_.CommandLine -and $_.CommandLine -match [regex]::Escape("$Records\bin\pompom-"))
  }
  return @($mine | Where-Object { (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid -eq $MySid })
}

# The version folders Pompom's processes run from now: the version named by its folder; in an older
# install, through `current` (as its launcher and login service started it), the folder that link leads to.
function Get-VersionsInUse {
  $leads = Get-LegacyTarget
  $used = New-Object Collections.Generic.List[string]
  foreach ($p in @(Get-PompomProcesses)) {
    $exe = [string]$p.ExecutablePath
    if (-not $exe) { continue }
    if ($leads -and $exe.StartsWith("$Current\", [StringComparison]::OrdinalIgnoreCase)) { $used.Add($leads); continue }
    if ($exe.StartsWith("$Versions\", [StringComparison]::OrdinalIgnoreCase)) {
      $used.Add((Join-Path $Versions ($exe.Substring($Versions.Length + 1) -split '\\')[0]))
    }
  }
  return @($used)
}

# Pompom's Markdown file type, its place among Settings' default apps and its Start menu shortcut
# (docs/markdown-reader-step4-plan.md, part 4), each removed only while it is still Pompom's: the
# type only while it carries Pompom's mark for this install, each value only while it says what
# Pompom wrote, the shortcut only while it runs this launcher. A default the user chose then
# names a type that is gone, so Windows asks which app next time.
# Whether a folder Pompom recorded is this install's root, however it is reached (a junction or
# link above AppData gives Node's real path where this script has the one Windows gave): a file
# made here for the moment is looked for there.
function Test-SameFolder([string]$Other) {
  if (-not $Other) { return $false }
  if ($Other -ieq $Root) { return $true }
  # Only a folder on a local drive is looked at: never a share, a device or another provider (Codex review).
  if ($Other -notmatch '^[A-Za-z]:\\[^:*?"<>|]*$') { return $false }
  # A drive letter may name a share (a mapped drive): only a fixed disk is looked at (Codex recheck).
  try { if (([System.IO.DriveInfo]::new($Other.Substring(0, 1))).DriveType -ne 'Fixed') { return $false } } catch { return $false }
  if (-not (Test-Path -LiteralPath $Other -PathType Container)) { return $false }
  $probe = '.pompom-same-' + [guid]::NewGuid().ToString('N')
  $here = Join-Path $Root $probe
  try {
    New-Item -ItemType File -Path $here -Force | Out-Null
    return (Test-Path -LiteralPath (Join-Path $Other $probe))
  } catch { return $false } finally { Remove-Item -LiteralPath $here -Force -ErrorAction SilentlyContinue }
}

function Remove-MarkdownFileType {
  $cu = [Microsoft.Win32.Registry]::CurrentUser
  $typeKey = 'Software\Classes\Pompom.Markdown'
  $t = $cu.OpenSubKey($typeKey)
  $ours = $false
  # A type of that name anywhere Windows looks (the machine's classes too, merged with yours).
  $m = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($typeKey)
  $typeThere = [bool]$t -or [bool]$m
  if ($m) { $m.Close() }
  if ($t) { $ours = Test-SameFolder ([string]$t.GetValue('PompomInstall', '', 'DoNotExpandEnvironmentNames')); $t.Close() }
  if ($ours) { $cu.DeleteSubKeyTree($typeKey, $false) }
  # Open with and Settings' line belong to the type and the Capabilities: kept with them when
  # another install's or one made by hand (Codex review). With no type of that name at all, Open
  # with's value names nothing and only Pompom writes it, so it goes too (the Windows 11 test machine, 5 November 2026;
  # the machine's classes looked at too, Codex recheck).
  if ($ours -or -not $typeThere) { foreach ($ext in @('.md', '.markdown', '.mdown', '.mkd')) {
    $k = $cu.OpenSubKey("Software\Classes\$ext\OpenWithProgids", $true)
    if ($k) {
      if ($k.GetValueNames() -contains 'Pompom.Markdown') { $k.DeleteValue('Pompom.Markdown') }
      $empty = $k.ValueCount -eq 0 -and $k.SubKeyCount -eq 0
      $k.Close()
      if ($empty) { $cu.DeleteSubKey("Software\Classes\$ext\OpenWithProgids", $false) }
    }
  } }
  $caps = 'Software\Pompom\Capabilities'
  $c = $cu.OpenSubKey($caps)
  $capsOurs = $false
  if ($c) {
    $icon = [string]$c.GetValue('ApplicationIcon', '')
    $capsOurs = ([string]$c.GetValue('ApplicationName', '')) -eq 'Pompom' -and $icon -like '*\pompom.ico,0' -and (Test-SameFolder (Split-Path -Parent $icon.Substring(0, $icon.Length - 2)))
    $c.Close()
  }
  if ($capsOurs) {
    $cu.DeleteSubKeyTree($caps, $false)
    $p = $cu.OpenSubKey('Software\Pompom')
    if ($p) { $empty = $p.SubKeyCount -eq 0 -and $p.ValueCount -eq 0; $p.Close(); if ($empty) { $cu.DeleteSubKey('Software\Pompom', $false) } }
  }
  $r = if ($capsOurs) { $cu.OpenSubKey('Software\RegisteredApplications', $true) } else { $null }
  if ($r) { if (([string]$r.GetValue('Pompom', '')) -eq $caps) { $r.DeleteValue('Pompom') }; $r.Close() }
  $lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Pompom.lnk'
  if (Test-Path -LiteralPath $lnk) {
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
    if ($s.TargetPath -like '*\wscript.exe' -and $s.Arguments -match '^//B //Nologo (?:"([^"]+)\\open\.vbs"|([^\s"]+)\\open\.vbs)$' -and (Test-SameFolder $(if ($Matches[1]) { $Matches[1] } else { $Matches[2] }))) { Remove-Item -LiteralPath $lnk -Force }
  }
  foreach ($f in @('open.vbs', 'pompom.ico')) {
    $part = Join-Path $Root $f
    if (Test-Path -LiteralPath $part) { Remove-Item -LiteralPath $part -Force }
    # A part left by a write that failed half way (platform/windows-files.ts).
    foreach ($left in @(Get-ChildItem -LiteralPath $Root -Force -Filter "$f.*.new" -ErrorAction SilentlyContinue)) { Remove-Item -LiteralPath $left.FullName -Force }
  }
  try {
    Add-Type -Namespace Pompom -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, System.IntPtr a, System.IntPtr b);'
    [Pompom.Shell]::SHChangeNotify(0x08000000, 0, [System.IntPtr]::Zero, [System.IntPtr]::Zero)
  } catch { }
}

# The picture reader's wall: its AppContainer may read and run only these parts of a version, each
# granted here where the version lands and taken away with it. A package without a reader has
# none of this; one that cannot be granted leaves pictures unread and held, and says nothing more.
function Set-ReaderAccess([string]$Version, [string]$Verb) {
  $script:ReaderAccessDone = $true
  $wall = Join-Path $Version 'reader\pompom-wall.exe'
  if (-not (Test-Path -LiteralPath $wall)) { return }
  # Never stops an install or an uninstall, even if the helper cannot start at all (a policy, an
  # antivirus): the reader then asks for these itself, and without them reads nothing.
  $was = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    & $wall $Verb --rx (Join-Path $Version 'libexec\node.exe') --rx (Join-Path $Version 'reader') --rx (Join-Path $Version 'lib\node_modules') --ro (Join-Path $Version 'reader\models') 2>&1 | Out-Null
    $script:ReaderAccessDone = ($LASTEXITCODE -eq 0)
  } catch {
    $script:ReaderAccessDone = $false
  } finally {
    $ErrorActionPreference = $was
    $global:LASTEXITCODE = 0
  }
}

function Invoke-Uninstall {
  # 1. Each login service is removed by Pompom itself, which stops its server cleanly first.
  $running = Get-CurrentFolder
  $node = if ($running) { Join-Path $running 'libexec\node.exe' } else { Join-Path $Current 'libexec\node.exe' }
  $main = if ($running) { Join-Path $running 'lib\main.js' } else { Join-Path $Current 'lib\main.js' }
  foreach ($def in @(Get-ChildItem -LiteralPath (Join-Path $Records 'bin') -Filter 'pompom-*.json' -ErrorAction SilentlyContinue)) {
    try { $vault = (Get-Content -LiteralPath $def.FullName -Raw -Encoding UTF8 | ConvertFrom-Json).vault } catch { continue }
    if ((Test-Path -LiteralPath $node) -and $vault) {
      & $node $main stop --vault $vault | Out-Null
    }
  }
  # What Pompom could not remove (its vault gone, say): the value goes, which ends its keeper once
  # its server stops; the server is then ended.
  foreach ($name in @(Get-SignInValues)) {
    Remove-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name $name
  }
  foreach ($p in @(Get-PompomProcesses)) { Stop-Process -Id $p.ProcessId -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 2
  # 2. Nothing is removed while anything of Pompom's still runs or still starts at sign-in.
  # Always wrapped in @(...): a function's list of none comes back as nothing, and of one as that
  # one, and neither has a Count under strict mode in Windows PowerShell 5.1.
  $left = @(Get-PompomProcesses)
  if (@(Get-SignInValues).Count -gt 0 -or $left.Count -gt 0) {
    Stop-Install "Pompom is still running or still starts at sign-in, so nothing was removed. Sign out and in again, then run this again."
  }
  # Pompom's own certificate out of Windows' trust, and its keys out of the Credential Manager,
  # while its program is here to do it (docs/windows-https-plan.md, section 8). Windows asks to
  # confirm the removal; whatever is answered, the keys are deleted. What is left is said, and
  # its records are kept so it can be tried again.
  # Run whatever files are left: keys can be in the store with https.json lost.
  $httpsLeft = $false
  if ((Test-Path -LiteralPath $node) -and (Test-Path -LiteralPath $main)) {
    if (Test-Path -LiteralPath (Join-Path $Records 'https.json')) {
      Say "Windows may now ask to delete Pompom's own certificate from the Root Store: choose Yes (its first button is No)."
    }
    & $node $main https remove
    if ($LASTEXITCODE -ne 0) { $httpsLeft = $true }
  } elseif ((Test-Path -LiteralPath (Join-Path $Records 'https.json')) -or (Test-Path -LiteralPath (Join-Path $Records 'https'))) {
    $httpsLeft = $true
  }
  # Open with, Settings' default apps and the Start menu, while still Pompom's (part 4). Run by
  # this script, not the CLI, so it is done even when Pompom's program cannot run.
  Remove-MarkdownFileType
  # 3. The install, by name: the pointer and any older link first, a link never followed.
  Remove-Junction $Current
  if (Test-Path -LiteralPath $Pointer) { Remove-Item -LiteralPath $Pointer -Force }
  foreach ($f in @('update.json', 'update-state.json', 'current.txt.new')) {
    $part = Join-Path $Root $f
    if (Test-Path -LiteralPath $part) { Remove-Item -LiteralPath $part -Force }
  }
  Clear-Trial
  if (Test-Path -LiteralPath (Join-Path $Root '.install-lock')) { Remove-Item -LiteralPath (Join-Path $Root '.install-lock') -Recurse -Force }
  # A guard (and a cleared owner file) a crashed taker left beside the lock.
  foreach ($g in @(Get-ChildItem -LiteralPath $Root -Force -Filter '.install-lock-taking*' -ErrorAction SilentlyContinue)) {
    Remove-Item -LiteralPath $g.FullName -Recurse -Force
  }
  if (Test-Path -LiteralPath $Versions) {
    foreach ($v in Get-ChildItem -LiteralPath $Versions -Force) {
      Set-ReaderAccess $v.FullName '--remove'
      Remove-Part $v.FullName
    }
    if (-not (Get-ChildItem -LiteralPath $Versions -Force)) { Remove-Item -LiteralPath $Versions -Force }
  }
  if (Test-Path -LiteralPath $Launcher) { Remove-Item -LiteralPath $Launcher -Force }
  Remove-FromPath $Root
  if ((Test-Path -LiteralPath $Root) -and -not (Get-ChildItem -LiteralPath $Root -Force)) { Remove-Item -LiteralPath $Root -Force }
  # 4. Pompom's records for this computer, only on a yes, each part by name, never a notebook.
  if ((Test-Path -LiteralPath $Records) -and (Ask "Also delete Pompom's records on this computer (its caches, recent versions of your notes, captures not yet kept, logs) in ${Records}?")) {
    # Every part Pompom makes there (the Windows 11 test machine: captures and port.json were left, so the folder stayed).
    # What finding Pompom's certificate again needs stays, if taking it out failed.
    $parts = @('vaults', 'bin', 'logs', 'run', 'locks', 'grants', 'captures', 'port.json', 'default-app.json', 'update.json', 'update-state.json', 'config.json')
    if (-not $httpsLeft) { $parts += @('https', 'https.json') }
    foreach ($part in $parts) { Remove-Part (Join-Path $Records $part) }
    foreach ($f in @(Get-ChildItem -LiteralPath $Records -Force -Filter 'config.json.*' -ErrorAction SilentlyContinue)) { Remove-Part $f.FullName }
    if (-not (Get-ChildItem -LiteralPath $Records -Force)) { Remove-Item -LiteralPath $Records -Force }
  }
  if ($httpsLeft) { Say "Pompom's own certificate may still be trusted for you: remove 'Pompom on this computer' in certmgr.msc, under Trusted Root Certification Authorities. Its keys may still be in the Credential Manager too: under Windows Credentials, remove Pompom's entries whose names include https-authority and https-server." }
  foreach ($k in $Kept) { Say "Kept ${k}: it holds notes." }
  Say 'Pompom is removed. Your notes are where they were; model keys stay in the Credential Manager.'
}

# ---------------------------------------------------------------------------------------------
# PATH, for this person only

function Get-UserPath {
  $k = Get-Item -LiteralPath 'HKCU:\Environment'
  return [string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
}
function Set-UserPath([string]$Value) {
  # REG_EXPAND_SZ, as Windows keeps it, so entries like %USERPROFILE% stay as they are.
  New-ItemProperty -LiteralPath 'HKCU:\Environment' -Name Path -Value $Value -PropertyType ExpandString -Force | Out-Null
  # Tell the desktop, or Explorer keeps the old PATH and a terminal opened from it does not find pompom.
  try {
    Add-Type -Namespace Pompom -Name Broadcast -MemberDefinition '[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);'
    $r = [UIntPtr]::Zero
    [void][Pompom.Broadcast]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 2000, [ref]$r)
  } catch { }
}
function Add-ToPath([string]$Dir) {
  $parts = @((Get-UserPath) -split ';' | Where-Object { $_ })
  if ($parts | Where-Object { $_.TrimEnd('\') -ieq $Dir }) { return $false }
  Set-UserPath ((@($parts) + $Dir) -join ';')
  return $true
}
function Remove-FromPath([string]$Dir) {
  $parts = @((Get-UserPath) -split ';' | Where-Object { $_ })
  $kept = @($parts | Where-Object { $_.TrimEnd('\') -ine $Dir })
  if ($kept.Count -ne $parts.Count) { Set-UserPath ($kept -join ';') }
}

# ---------------------------------------------------------------------------------------------

if ($Uninstall) {
  if (-not (Test-Path -LiteralPath $Root) -and -not (Test-Path -LiteralPath $Records)) { Say 'Pompom is not installed.'; return }
  # Removing runs what current leads to and walks versions and the records: checked first, as an install does.
  Assert-InstallFolders
  Invoke-Uninstall
  return
}

if ($Version -like '@*' -or $Sha256Win32X64 -like '@*' -or $Line -like '@*' -or ($Source -like '@*' -and -not $TestSource) -or (-not $Source -and $Repo -like '@*')) {
  Stop-Install 'this is the template, not a release: its version and checksums are not filled in.'
}
if ($Source) {
  if (-not $TestSource -and $Source -notlike 'https://*') { Stop-Install "the link is not https://: $Source" }
} elseif ($Repo -cnotmatch '\A[A-Za-z0-9-]+/[A-Za-z0-9._-]+\z' -or @('.', '..') -contains $Repo.Split('/')[1]) {
  # A release: the one repository pattern stamp.ts keeps, never . or .. as its name.
  Stop-Install "not a repository on GitHub: $Repo"
}

# 1. Only you can change where Pompom goes, before anything is fetched.
foreach ($d in @($Programs, $Root, $Versions)) {
  if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Path $d | Out-Null }
}
Assert-InstallFolders
# One install or update at a time: the folder the updater takes too (Pompom's own updates hold it).
$LockDir = Join-Path $Root '.install-lock'
$LockPid = Join-Path $LockDir 'pid'
function Read-LockOwner([string]$Dir) {
  $file = Join-Path $Dir 'pid'
  if (Test-Path -LiteralPath $file) {
    $text = Get-Content -LiteralPath $file -Raw -ErrorAction SilentlyContinue
    if ($text) { return $text.Trim() }
  }
  return ''
}
# This start of the computer, as Pompom's updater reads it too: Windows' BootId, a number counted up
# at each start. Empty when it cannot be read. Every lock-taker writes it beside its number (2.8 b).
function Get-BootId {
  try {
    $id = (Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters' -Name BootId -ErrorAction Stop).BootId
    return ([uint32]$id).ToString([Globalization.CultureInfo]::InvariantCulture)
  } catch { return '' }
}
$BootId = Get-BootId
# A lock is taken over only from a process that has gone: its pid file names its owner (an update's, and
# this script's, both). One naming no one, or anything but a positive whole number, goes by its age.
# One made in an earlier start of this computer is dead whatever number it names (2.8 b), told by the
# start's identity, never by clocks. A lock gone between two looks is dead too.
# Only what is known counts as dead: a lock that cannot be read while it is still there is busy, so
# two installs never run at once (Codex).
function Test-LockDead([string]$Dir) {
  try { $made = (Get-Item -LiteralPath $Dir -Force -ErrorAction Stop).LastWriteTime }
  catch { return -not (Test-Path -LiteralPath $Dir) }
  # A boot file that cannot be read yet (its owner still writing it) is passed over: the number decides.
  try {
    $bootFile = Join-Path $Dir 'boot'
    if ($BootId -and (Test-Path -LiteralPath $bootFile)) {
      $boot = [string](Get-Content -LiteralPath $bootFile -Raw -ErrorAction Stop)
      $boot = $boot.Trim()
      if ($boot -match '^[0-9A-Za-z-]{1,64}$' -and $boot -ne $BootId) { return $true }
    }
  } catch { }
  try {
    $owner = ''
    $pidFile = Join-Path $Dir 'pid'
    if (Test-Path -LiteralPath $pidFile) { $owner = ([string](Get-Content -LiteralPath $pidFile -Raw -ErrorAction Stop)).Trim() }
    if ($owner -match '^[1-9]\d{0,8}$') { return -not (Get-Process -Id ([int]$owner) -ErrorAction SilentlyContinue) }
    return ((Get-Date) - $made).TotalMinutes -gt 30
  } catch { return -not (Test-Path -LiteralPath $Dir) }
}
# A file made new, never written over: false when it is there already (2.8 a). New-Item makes a folder
# that is already there without a word, so the owner file is the one claim that cannot be made twice.
function New-OwnerFile([string]$Path, [string]$Text) {
  try {
    $f = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $b = [Text.Encoding]::ASCII.GetBytes($Text); $f.Write($b, 0, $b.Length) } finally { $f.Close() }
    return $true
  } catch {
    if (Test-Path -LiteralPath $Path) { return $false }
    throw
  }
}
# A guard names its taker in a file of its own name, owner-<pid>. One whose taker has gone loses that
# file, then the folder only while it is empty, so a guard made again in its place (holding its own
# taker's file) is never touched; one naming a live taker is left; one naming no one (a crash between
# making it and naming the taker) goes after two minutes (10 November 2026, option b).
function Clear-DeadGuard([string]$Guard) {
  if (-not (Test-Path -LiteralPath $Guard -PathType Container)) { return }
  $names = @(Get-ChildItem -LiteralPath $Guard -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
  if ($names.Count -eq 0) {
    if (((Get-Date) - (Get-Item -LiteralPath $Guard -Force).LastWriteTime).TotalMinutes -gt 2) {
      # Only while still empty: a taker may have named itself since the listing (Fable review).
      try { [IO.Directory]::Delete($Guard, $false) } catch { }
    }
    return
  }
  if ($names.Count -ne 1 -or $names[0] -notmatch '^owner-([1-9]\d{0,8})$') { return }
  $taker = [int]$Matches[1]
  if (Get-Process -Id $taker -ErrorAction SilentlyContinue) { return }
  # Only one clearer may go on: File.Delete does not fail on a file already gone, a move does, so the
  # second of two clearers stops here as rm and unlink do in the other two (Fable review).
  # Moved out beside the guard, so a crash before it is deleted leaves the guard empty (cleared by age).
  # A fresh name each time: one a crash left must never stop a later clearer (Codex).
  $gone = "$Guard-gone-$([guid]::NewGuid().ToString('N'))"
  try { [IO.File]::Move((Join-Path $Guard $names[0]), $gone) } catch { return }
  try { [IO.File]::Delete($gone) } catch { return }
  # Only an empty folder goes: a guard made again in its place holds its own taker's file.
  try { [IO.Directory]::Delete($Guard, $false) } catch { }
}
# Taken away one at a time (a folder beside the lock, naming its taker), checked under that guard to be
# still the dead lock that was seen, so a live lock made in its place is never touched.
# All of it inside one try: a lock or guard that goes between two looks is no reason to stop (2.8 a).
try {
  if (Test-Path -LiteralPath $LockDir) {
    $seen = Read-LockOwner $LockDir
    if (Test-LockDead $LockDir) {
      $guard = "$LockDir-taking"
      $mine = Join-Path $guard "owner-$PID"
      Clear-DeadGuard $guard
      New-Item -ItemType Directory -Path $guard -ErrorAction Stop | Out-Null
      try {
        # Our own name, made new; and alone in the guard, since New-Item may have made it over
        # another taker's: then neither goes on (2.8 a).
        if ((New-OwnerFile $mine '') -and
            (@(Get-ChildItem -LiteralPath $guard -Force -ErrorAction Stop).Count -eq 1) -and
            ((Read-LockOwner $LockDir) -eq $seen) -and (Test-LockDead $LockDir)) {
          Remove-Item -LiteralPath $LockDir -Recurse -Force -ErrorAction Stop
        }
      } finally {
        try { [IO.File]::Delete($mine) } catch { }
        try { [IO.Directory]::Delete($guard, $false) } catch { }
      }
    }
  }
} catch { }
$Busy = "another install or update of Pompom is running. Wait for it to finish, then try again."
try { New-Item -ItemType Directory -Path $LockDir -ErrorAction Stop | Out-Null }
catch { Stop-Install $Busy }
# Made new: an owner file already there is another's, whose folder this one was made over (2.8 a).
$owned = $false
try { $owned = New-OwnerFile $LockPid ([string]$PID) }
catch {
  Remove-Item -LiteralPath $LockDir -Recurse -Force -ErrorAction SilentlyContinue
  Stop-Install "could not write in $Root. Is the disk full?"
}
if (-not $owned) { Stop-Install $Busy }
# Which start of the computer made it; without it the lock goes by its number and age.
if ($BootId) { try { [void](New-OwnerFile (Join-Path $LockDir 'boot') $BootId) } catch { } }
try {
$First = -not (Test-Path -LiteralPath $Pointer) -and -not (Test-Path -LiteralPath $Current)
$Dest = Join-Path $Versions $Version
$Before = $null
if (-not $First) { $Before = Get-CurrentFolder }
# Never back to an older version unasked (security review, area 6): an old installer, genuine and
# signed, run again would otherwise put its older Pompom over a newer one. Judged before anything is
# fetched, so no downloaded code runs first. Versions not named as releases are not compared.
if ($Before -and -not $Rollback) {
  $Have = Split-Path -Leaf $Before
  if ((Test-ReleaseName $Have) -and (Test-ReleaseName $Version) -and (Test-ReleaseBefore $Version $Have)) {
    Stop-Install "Pompom $Have is installed, newer than this installer's $Version. Nothing was changed. To go back to $Version on purpose, run this installer again with -Rollback. If you pasted one line ending in | iex, paste this one instead: & ([scriptblock]::Create((irm $Line))) -Rollback"
  }
}
# A copy of a version that Pompom runs from now is never replaced (its files are in use, and
# removing them half way would break it): this version, already installed and running, is left as
# it is, and only the launcher and PATH are written again.
$InUse = @(Get-VersionsInUse)
$Keep = [bool]($InUse | Where-Object { $_ -ieq $Dest })
# The version current.txt names is never removed for a reinstall, even when no process runs it at this
# moment (a keeper between two starts would find it half deleted): a whole one is left as it is. One
# that cannot even say its help is damaged (a power cut, an antivirus): it is fetched again, which is
# what running the install line once more is for.
if (-not $Keep -and -not $First -and $Before -ieq $Dest -and (Test-Path -LiteralPath (Join-Path $Dest 'libexec\node.exe')) -and (Test-Path -LiteralPath (Join-Path $Dest 'lib\main.js')) -and (Test-Runs $Dest)) { $Keep = $true }
if ($Keep) {
  Say "Pompom $Version is installed and running; it was left as it is."
  # An update stopped half way can leave current missing, or naming another version, while this
  # version still runs: current.txt is made to name it again, so the launcher written below works.
  # Not on trial either way (Set-CurrentFolder clears it too): a keeper's going back waiting for this
  # lock must not undo the version installed by hand (Codex).
  if ((Get-CurrentFolder) -ine $Dest -or (Test-Path -LiteralPath $Current)) { Set-CurrentFolder $Version } else { Clear-Trial }
}

if (-not $Keep) {
# 2 and 3. Fetched into a fresh folder of its own, and checked before anything is unpacked.
$Top = "pompom-$Version-win32-x64"
$Name = "$Top.zip"
$Work = Join-Path $Root (".install-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Work | Out-Null
# Where this version's old copy is while the new one takes its place.
$Replaced = $null
try {
  $Zip = Join-Path $Work $Name
  if ($TestSource -or $TestFetch) { Get-TestArchive $Name $Zip }
  elseif ($Source) { Get-Https "$Source/$Name" $Zip }
  else { Get-Https "https://github.com/$Repo/releases/download/v$Version/$Name" $Zip }
  $sum = (Get-FileHash -LiteralPath $Zip -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($sum -ne $Sha256Win32X64) { Stop-Install "the archive's SHA-256 is $sum, not this release's; nothing was changed." }
  # A release's archive, against GitHub's build attestation when gh is there and signed in, as
  # install.sh does; a test fetch and the friends' link have none.
  if (-not $Source -and -not $TestSource -and -not $TestFetch) {
    $gh = @(Get-Command gh -CommandType Application -ErrorAction SilentlyContinue)
    if ($gh.Count -eq 0) {
      Say "Checked its SHA-256. (With GitHub's gh installed, its build attestation is checked too.)"
    } else {
      $ghExe = $gh[0].Source
      # github.com's own sign-in alone: `gh auth status` also fails for an expired second account or
      # another host, and that must never turn the check off. A GH_HOST of another host is set aside
      # for the check, then put back.
      $noToken = (Invoke-Quiet $ghExe @('auth', 'token', '--hostname', 'github.com')) -ne 0
      # A gh from before `auth token` (2.17) fails that too, signed in or not: its `auth status` tells.
      if ($noToken -and (Invoke-Quiet $ghExe @('auth', 'status', '--hostname', 'github.com')) -eq 0) {
        Stop-Install "this gh is too old to check GitHub's build attestation; nothing was changed. Update gh to 2.49 or later, then run this installer again."
      }
      if ($noToken) {
        Say "Checked its SHA-256. (gh is not signed in to github.com, so its build attestation was not checked.)"
      } else {
        $ghHost = $env:GH_HOST
        try {
          $env:GH_HOST = 'github.com'
          $verified = Invoke-Quiet $ghExe @('attestation', 'verify', $Zip, '--repo', $Repo, '--signer-workflow', "$Repo/.github/workflows/release.yml")
        } finally { $env:GH_HOST = $ghHost }
        if ($verified -ne 0) { Stop-Install "gh could not confirm GitHub's build attestation for this archive; nothing was changed. If gh's sign-in to github.com has expired, run 'gh auth login'; if gh is older than 2.49, update it. Then run this installer again." }
        Say "Checked its SHA-256 and GitHub's build attestation."
      }
    }
  }

  # 4 and 5. Every entry checked, then unpacked, then checked to run here.
  Assert-Entries $Zip $Top
  $Unpacked = Join-Path $Work 'unpacked'
  [IO.Compression.ZipFile]::ExtractToDirectory($Zip, $Unpacked)
  $New = Join-Path $Unpacked $Top
  foreach ($item in Get-ChildItem -LiteralPath $New -Recurse -Force) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { Stop-Install "the archive made a link, $($item.FullName); nothing was changed." }
  }
  if ((Get-Content -LiteralPath (Join-Path $New 'VERSION') -Raw).Trim() -ne $Version) { Stop-Install 'the archive is not this version; nothing was changed.' }
  if (-not (Test-Runs $New)) { Stop-Install 'the new version does not run on this computer; nothing was changed.' }

  # A version installed again replaces its old copy; one holding notes is moved aside, never removed.
  # Which versions run is asked again here, right before anything is removed: a keeper may have
  # started this version while the archive was downloading, and its files must not go half way.
  $InUse = @($InUse) + @(Get-VersionsInUse)
  if ($InUse | Where-Object { $_ -ieq $Dest }) {
    Stop-Install "Pompom $Version started running while this was downloading; nothing was changed. Run this again to finish."
  }
  # Moved out of the way whole, in one step, before anything in it is removed: should a keeper start it
  # at this moment, Windows moves all of it or none, and current.txt never names half a folder (Codex).
  if (Test-Path -LiteralPath $Dest) {
    $Notes = Test-HoldsNotes $Dest
    if ($Notes) {
      # It leaves the versions, so the reader's access to it goes first (Codex); these paths only,
      # since the reader's profiles are shared with a version that may be running. The notes are
      # never at risk of this move, so a refusal is said and the install goes on.
      Set-ReaderAccess $Dest '--revoke'
      if (-not $script:ReaderAccessDone) { Say "Could not close the picture reader's access to that folder." }
      $Aside = Join-Path $Root ("kept-$Version." + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    } else { $Aside = Join-Path $Work 'replaced' }
    $Replaced = $Aside
    try { [IO.Directory]::Move($Dest, $Aside) }
    catch {
      # It stays where it was, so the picture reader may read there again.
      if ($Notes) { Set-ReaderAccess $Dest '--grant' }
      Stop-Install "Windows would not move ${Dest}: Pompom may have started from it, or another program has it open. Nothing was changed. Run this again to finish."
    }
  }
  [IO.Directory]::Move($New, $Dest)
  if ($Replaced -and $Notes) { Say "Moved $Dest aside to ${Replaced}: it held notes." }
  Set-ReaderAccess $Dest '--grant'
  # The pointer moves last: a running Pompom notices and moves to the new version when it is safe.
  Set-CurrentFolder $Version
} finally {
  # Stopped between the two moves: the old copy goes back, so Pompom is never left with neither. One
  # that cannot go back is kept where it is, never removed with the work folder.
  $Stuck = $false
  if ($Replaced -and (Test-Path -LiteralPath $Replaced) -and -not (Test-Path -LiteralPath $Dest)) {
    try {
      [IO.Directory]::Move($Replaced, $Dest)
      # Back among the versions: its access, taken away before the move, comes back with it.
      if ($Notes) { Set-ReaderAccess $Dest '--grant' }
    }
    catch { $Stuck = $true; [Console]::Error.WriteLine("Your copy of Pompom is in $Replaced. Run this installer again to finish.") }
  }
  if (-not $Stuck) { Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue }
}
}

# The version before is kept; older ones go, unless they hold notes or Pompom still runs from one
# (a server not yet moved to a newer version): that one goes at a later update. Which ones run is
# asked again here, so one started since is kept too.
$InUse = @($InUse) + @(Get-VersionsInUse)
foreach ($v in @(Get-ChildItem -LiteralPath $Versions -Force)) {
  if ($v.FullName -ieq $Dest -or ($Before -and $v.FullName -ieq $Before)) { continue }
  if ($InUse | Where-Object { $_ -ieq $v.FullName }) { Say "Kept $($v.FullName) for now: Pompom still runs from it."; continue }
  try { Remove-Part $v.FullName } catch { Say "Could not remove $($v.FullName) yet; it goes at the next update." }
}
foreach ($k in $Kept) { Say "Kept ${k}: it holds notes." }

# 6. The command, through current.txt, and the folder on your PATH.
$launcherText = "@echo off`r`nrem Pompom: runs the current version. Written by Pompom's install script.`r`nsetlocal DisableDelayedExpansion`r`nfor %%v in (NODE_OPTIONS NODE_PATH NODE_PRESERVE_SYMLINKS NODE_COMPILE_CACHE NODE_V8_COVERAGE NODE_REPL_EXTERNAL_MODULE UV_THREADPOOL_SIZE NAPI_RS_NATIVE_LIBRARY_PATH NAPI_RS_ENFORCE_VERSION_CHECK) do set `"%%v=`"`r`nset `"V=`"`r`nif exist `"%~dp0current.txt`" set /p V=<`"%~dp0current.txt`"`r`nif not defined V (echo Pompom is not installed here: run its install line again.& exit /b 1)`r`nfor /f `"delims=0123456789.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-`" %%x in (`"%V%`") do (echo Pompom: current.txt does not name a version.& exit /b 1)`r`nif not exist `"%~dp0versions\%V%\lib\main.js`" (echo Pompom's program is missing here: run its install line again. Your notes are not touched.& exit /b 1)`r`n`"%~dp0versions\%V%\libexec\node.exe`" `"%~dp0versions\%V%\lib\main.js`" %*`r`nexit /b %ERRORLEVEL%`r`n"
# One left over goes first, never written through: it could be a link to something of yours.
if (Test-Path -LiteralPath "$Launcher.new" -PathType Leaf) { Remove-Item -LiteralPath "$Launcher.new" -Force }
[IO.File]::WriteAllText("$Launcher.new", $launcherText, (New-Object Text.ASCIIEncoding))
Move-Item -LiteralPath "$Launcher.new" -Destination $Launcher -Force

# 6a. A login service an earlier install made names `current\...` in its saved keeper, which no longer
# exists (current.txt took its place): each such service is set up again by this version, which ends the
# old keeper and writes one that looks the version up (a new keeper has the word current.txt in it).
$BinDir = Join-Path $Records 'bin'
if (Test-Path -LiteralPath $BinDir) {
  foreach ($k in @(Get-ChildItem -LiteralPath $BinDir -Filter '*.vbs' -File -ErrorAction SilentlyContinue)) {
    try {
      $text = Get-Content -LiteralPath $k.FullName -Encoding Unicode -Raw
      if ($text -notmatch 'current\.txt' -and $text -match '\\current\\libexec\\node\.exe') {
        $def = Get-Content -LiteralPath ([IO.Path]::ChangeExtension($k.FullName, '.json')) -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($def.vault) {
          # Bounded: a server that cannot start here (no desktop session) must not hold the install up.
          # The notebook through POMPOM_VAULT, as in 8: a path on the command line would pass through
          # cmd.exe in the launcher, which expands a %NAME% in it. Set for this command only.
          $vaultWas = $env:POMPOM_VAULT
          $env:POMPOM_VAULT = [string]$def.vault
          try { $p = Start-Process -FilePath $Launcher -ArgumentList @('start') -WindowStyle Hidden -PassThru }
          finally { $env:POMPOM_VAULT = $vaultWas }
          # pompom start waits up to five minutes for a server still starting on a busy computer; the
          # service is set up by then, so a start still waiting is said as starting, never as failed.
          if (-not $p.WaitForExit(90000)) {
            Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
            Say "Pompom is taking a while to set up its login service for $($def.vault) again, as this computer is busy. If pompom open does not open it in a few minutes, run pompom start in that notebook."
            continue
          }
          if ($p.ExitCode -ne 0) { throw 'start failed' }
          Say "Pompom's login service for $($def.vault) was set up again for this version."
        }
      }
    } catch { Say "Could not set up the login service in $($k.FullName) again; run pompom start in that notebook." }
  }
}
Remove-LegacyCurrent
$addedPath = Add-ToPath $Root

Say "Pompom $Version is installed in $Root."
if ($addedPath) { Say 'Open a new terminal window to use the pompom command.' }
$GitSaid = Show-GitNote

# 6b. Keeping up to date (docs/auto-update-plan.md): on, from the link this came from, said plainly.
# A choice made before (switched off in Settings) is kept. A test install keeps nothing.
# A file that cannot be read is replaced.
$Config = Join-Path $Root 'update.json'
function Test-UpdateConfig {
  # Read as the updater reads it, by this version's own Node. Should it not run at all, the check below stands.
  $rule = "let c;try{c=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))}catch{process.exit(3)}process.exit(c&&typeof c.enabled==='boolean'&&(c.channel==='friends'||c.channel==='public')&&typeof c.base==='string'&&c.base.startsWith('https://')?0:3)"
  try {
    & (Join-Path $Dest 'libexec\node.exe') -e $rule $Config 2>$null
    if ($LASTEXITCODE -eq 3) { return $false }
  } catch { }
  try {
    $c = Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json
    return (($c.enabled -is [bool]) -and (@('friends', 'public') -ccontains $c.channel) -and ($c.base -is [string]) -and $c.base.StartsWith('https://'))
  } catch { return $false }
}
if (-not $TestSource -and (Test-Path -LiteralPath $Config -PathType Container)) {
  # Never removed: only a file is Pompom's own, and a folder may hold anything.
  Say "Left $Config as it is: it is a folder, where Pompom keeps its update setting in a file. Move it away and paste the install line again to keep Pompom up to date."
} elseif (-not $TestSource -and (Test-Path -LiteralPath $Config) -and -not (Test-UpdateConfig)) {
  Remove-Item -LiteralPath $Config -Force -ErrorAction SilentlyContinue
}
if (-not $TestSource -and -not (Test-Path -LiteralPath $Config)) {
  if ($Source -match '^https://[A-Za-z0-9./_:-]+$') {
    [IO.File]::WriteAllText("$Config.new", "{`"enabled`": true, `"channel`": `"friends`", `"base`": `"$Source`"}`n", (New-Object Text.ASCIIEncoding))
    Move-Item -LiteralPath "$Config.new" -Destination $Config
    Say 'Pompom keeps itself up to date: once a day it asks this site for a new version and sends nothing else. Switch it off in Settings.'
  } elseif (-not $Source) {
    # A release: the repository was checked against its pattern above, so it is safe in the JSON.
    [IO.File]::WriteAllText("$Config.new", "{`"enabled`": true, `"channel`": `"public`", `"base`": `"https://github.com/$Repo/releases/latest/download`"}`n", (New-Object Text.ASCIIEncoding))
    Move-Item -LiteralPath "$Config.new" -Destination $Config
    Say 'Pompom keeps itself up to date: it checks GitHub for a new version once a day and sends nothing else. Switch it off in Settings.'
  } else { Say 'Pompom could not set itself to keep up to date; paste this line again for each new version.' }
}
} finally {
  # Let go only of the lock this run took.
  $held = Get-Content -LiteralPath $LockPid -Raw -ErrorAction SilentlyContinue
  if ($held -and $held.Trim() -eq [string]$PID) { Remove-Item -LiteralPath $LockDir -Recurse -Force -ErrorAction SilentlyContinue }
}

# 6b. Search by meaning's file (docs/search-by-meaning-plan.md, section 4), on a first install only:
# asked once, Return is yes, before anything starts the server, which gets the file in the
# background. The command says whether to ask and in what words; with nobody at the console nothing
# is asked and nothing kept. An update is not asked: the command bar offers the file when it helps.
# Each call has a deadline; nothing is kept for a question nobody could answer (Codex, step 8).
if ($First -and ($TestAnswer -or [Environment]::UserInteractive)) {
  try {
    $said = Invoke-LauncherWithin $MeaningDeadline @('meaning', 'offer', '--json')
    $offer = if ($said) { $said | ConvertFrom-Json } else { $null }
    if ($offer -and $offer.ask) {
      Say ''
      $answer = AskKept ([string]$offer.question)
      if ($answer) {
        $answerKept = Invoke-LauncherWithin $MeaningDeadline @('meaning', 'offer', '--answer', $answer)
        if ($answer -eq 'yes' -and $null -ne $answerKept) { Say 'The download starts when Pompom first opens. Settings, under Search by meaning, shows how far it is.' }
      }
    }
  } catch { }
}

# 7. A notebook, only when asked: on a first install Return is yes (11 December 2026).
$doInit = $Init -or ($First -and -not $NoInit -and (AskYes 'Set up your notebook now?'))
# What git this computer needs, where it was said above, is not said a second time by init.
if ($doInit) {
  $gitSaidBefore = $env:POMPOM_GIT_SAID
  $env:POMPOM_GIT_SAID = if ($GitSaid) { '1' } else { $null }
  try { & $Launcher init } finally { $env:POMPOM_GIT_SAID = $gitSaidBefore }
}

# A server of an older version moves to this one by itself, once it is not busy and nobody has
# written for two minutes (its update watch). The browser is opened only once the new one serves:
# the older one's opening may be what this update fixes (Windows gave its sign-in page to Word,
# alpha.19). Only the server that the notebook's own login service keeps counts (its keeper runs
# that notebook's pompom-<id>.vbs): a server started by hand never moves, one for another notebook
# is not the one opened, and a pompom mcp of the older version, held by another app, never ends.
# Bounded. 'none' when no keeper of the notebook runs (pompom open then says so, or it is started),
# 'ready' once a server of this version runs under it, 'late' when the older one has not moved.
function Wait-NewServer([string]$vault) {
  $ids = @(foreach ($d in @(Get-ChildItem -LiteralPath (Join-Path $Records 'bin') -Filter 'pompom-*.json' -File -ErrorAction SilentlyContinue)) {
    try { if ([string](Get-Content -LiteralPath $d.FullName -Raw -Encoding UTF8 | ConvertFrom-Json).vault -ieq $vault) { $d.BaseName } } catch { }
  })
  $end = (Get-Date).AddSeconds(180)
  $keptSince = $null
  $said = $false
  while ($true) {
    $mine = @(Get-PompomProcesses)
    $keepers = @($mine | Where-Object { $proc = $_; $_.Name -ieq 'wscript.exe' -and @($ids | Where-Object { ([string]$proc.CommandLine).IndexOf("\$_.vbs", [StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count -gt 0 } | ForEach-Object { $_.ProcessId })
    if ($keepers.Count -eq 0) { return 'none' }
    $serves = @($mine | Where-Object { $_.Name -ieq 'node.exe' -and $keepers -contains $_.ParentProcessId -and ([string]$_.CommandLine) -match '\\lib\\main\.js"?\s+"?serve"?(\s|$)' })
    $olderServes = @($serves | Where-Object { -not ([string]$_.ExecutablePath).StartsWith("$Dest\", [StringComparison]::OrdinalIgnoreCase) })
    if ($serves.Count -gt 0 -and $olderServes.Count -eq 0) { return 'ready' }
    if ($serves.Count -eq 0) {
      # A keeper between two starts is given 20 seconds, then pompom open is left to say.
      if (-not $keptSince) { $keptSince = Get-Date }
      if (((Get-Date) - $keptSince).TotalSeconds -ge 20) { return 'none' }
    } else { $keptSince = $null }
    if ((Get-Date) -ge $end) { return 'late' }
    if (-not $said -and $olderServes.Count -gt 0) { Say "Waiting for Pompom to move to $Version before opening it..."; $said = $true }
    Start-Sleep -Milliseconds 1500
  }
}

# 8. After an update, Pompom opens again in the browser, so pasting the line is all a new version
# takes. Only for a notebook set up here, and never fails the install: a terminal away from the
# screen is told so by pompom open itself. Not running, it is started only when it already starts
# at sign-in for that notebook (the user chose that; pompom start would otherwise set up a login
# service they never asked for); otherwise they are told how. Every command is for that notebook,
# whatever folder the line was pasted in, through POMPOM_VAULT: a path on the command line would
# pass through cmd.exe in the launcher, which expands a %NAME% in it.
$registered = $null
try { $registered = [string](Get-Content -LiteralPath (Join-Path $Records 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json).defaultVault } catch { }
if (-not $doInit -and -not $First -and -not $NoOpen -and $registered) {
  # A refusal by pompom (exit 3 or 4) is said in its own words, never made an error that ends the
  # install: not by the user's PowerShell, nor by Stop here when its words are redirected (the last
  # step, so nothing after it relies on Stop).
  $ErrorActionPreference = 'Continue'
  $PSNativeCommandUseErrorActionPreference = $false
  # The user's own PowerShell keeps its POMPOM_VAULT: set for these commands only.
  $vaultBefore = $env:POMPOM_VAULT
  $env:POMPOM_VAULT = $registered
  try {
    Say ''
    $moved = Wait-NewServer $registered
    if ($moved -eq 'late') {
      Say "Pompom moves to $Version once it is not busy and nothing has been written for two minutes. Then run pompom open."
    } elseif ($moved -eq 'ready') {
      # The new server is starting under its keeper: until it has written where the terminal reaches
      # it, pompom open says it is not running (exit 3), so it is asked again for up to 30 seconds,
      # never started a second time.
      $until = (Get-Date).AddSeconds(30)
      do {
        $said = @(& $Launcher open 2>&1)
        $code = $LASTEXITCODE
        if ($code -ne 3 -or (Get-Date) -ge $until) { break }
        Start-Sleep -Seconds 1
      } while ($true)
      foreach ($line in $said) { Say ([string]$line) }
    } else {
      & $Launcher open
      # Exit 3: Pompom is not running for that notebook.
      if ($LASTEXITCODE -eq 3) {
        $starts = $false
        foreach ($d in @(Get-ChildItem -LiteralPath (Join-Path $Records 'bin') -Filter 'pompom-*.json' -File -ErrorAction SilentlyContinue)) {
          try { if ([string](Get-Content -LiteralPath $d.FullName -Raw -Encoding UTF8 | ConvertFrom-Json).vault -ieq $registered) { $starts = $true } } catch { }
        }
        if ($starts) {
          # Bounded, as in 6a: a server that cannot start here must not hold the install up.
          $p = Start-Process -FilePath $Launcher -ArgumentList @('start') -NoNewWindow -PassThru
          $null = $p.Handle
          if ($p.WaitForExit(90000)) { if ($p.ExitCode -eq 0) { & $Launcher open } }
          else { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; Say 'Pompom is taking a while to start: run pompom open in a minute.' }
        }
      }
    }
  } finally {
    $env:POMPOM_VAULT = $vaultBefore
  }
  # The install succeeded whatever pompom open said: its exit is not left behind for the caller.
  $global:LASTEXITCODE = 0
}
}
