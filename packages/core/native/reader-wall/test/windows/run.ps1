# Windows reader wall tests on the Windows 11 test machine (docs/picture-reader-plan.md, step 3 tests):
# copy pompom-wall.exe, probe.mjs and drive.mjs into C:\pompom-wall, then run this.
$ErrorActionPreference = "Stop"
$d = "C:\pompom-wall"; $ro = "$d\ro"
New-Item -ItemType Directory -Force $ro | Out-Null
Set-Content -Path "$ro\a.txt" -Value "hello"
$node = (Get-Command node).Source
$l = Start-Job { python -m http.server 4747 --bind 127.0.0.1 } -ErrorAction SilentlyContinue
& $node "$d\drive.mjs" "$d\pompom-wall.exe" $node $ro $env:USERPROFILE
if ($l) { Stop-Job $l; Remove-Job $l }
