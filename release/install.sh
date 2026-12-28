#!/bin/sh
# Pompom's install script for Linux and macOS (docs/release-plan.md, "How people install";
# docs/linux-build.md; docs/mac-install.md).
#
#   curl --proto '=https' --tlsv1.2 -fsSL https://withpompom.com/install.sh | sh
#       install, or update to this release
#   curl --proto '=https' --tlsv1.2 -fsSL https://withpompom.com/install.sh | sh -s -- --init
#       and then set up a notebook
#   curl --proto '=https' --tlsv1.2 -fsSL https://withpompom.com/preview/<code>/install.sh | sh
#       the friends' copy: the same, fetching the archive from beside the script at that link
#   sh install.sh --from <folder>
#       install from a folder holding this release's archives (copied from another computer, say)
#       rather than from GitHub; the archive is checked against the same SHA-256
#   sh install.sh --uninstall
#       remove Pompom (never your notes), from your desktop session: it stops Pompom first, and
#       removes nothing if it cannot
#
# On a Mac, Pompom's folder is ~/Library/Application Support/Pompom and its login service is in
# ~/Library/LaunchAgents, in place of ~/.local/share/pompom and ~/.config/systemd/user below.
#
# Always fetch this script with --proto '=https' as above: without it, curl may fetch it over plain
# HTTP, where anyone on the way could hand you other commands before any check here runs.
#
# What it does, in order, as you (never as root):
#   1. Checks that only you can change the folders Pompom uses (~/.local/share/pompom,
#      ~/.config/systemd/user, ~/.local/bin) and every folder above them. Where others can (a
#      group of your own alone, as Ubuntu gives you, does not count), it offers (asking first) to
#      close them, and stops if they stay open.
#   2. Fetches this release's archive for your processor from GitHub, over HTTPS only, into a
#      fresh folder of its own inside ~/.local/share/pompom.
#   3. Checks it against the SHA-256 written below for this release and, where GitHub's `gh` is
#      installed and signed in, against GitHub's build attestation for Pompom's release workflow.
#   4. Refuses any archive entry that would land outside its folder, and any link or other special
#      file in it.
#   5. Unpacks into ~/.local/share/pompom/versions/<version>, checks it runs here, and only then
#      moves the `current` link there. The version before is kept; older ones are removed,
#      unless they hold notes.
#   6. Links ~/.local/bin/pompom to the current version, and says how to add ~/.local/bin to your
#      PATH if it is missing, and how to get a newer git if this system's is too old for history.
#   7. Runs `pompom init` only if asked.
#
# Nothing here touches your notes, Pompom's records or your keyring, and nothing is sent anywhere
# but the requests for the archive (and gh's for the attestation).

set -eu
umask 077

# Filled in for each release by the release workflow (scripts/install/stamp.ts). A copy with these
# still in their @ form is a template and refuses to install.
VERSION='@POMPOM_VERSION@'
REPO='@POMPOM_REPO@'
# Where the archives are fetched from in place of GitHub's release: an https:// address, the
# friends' unlisted link. Empty for a release.
SOURCE='@POMPOM_SOURCE@'
SHA256_LINUX_X64='@POMPOM_SHA256_LINUX_X64@'
SHA256_LINUX_ARM64='@POMPOM_SHA256_LINUX_ARM64@'
SHA256_DARWIN_X64='@POMPOM_SHA256_DARWIN_X64@'
SHA256_DARWIN_ARM64='@POMPOM_SHA256_DARWIN_ARM64@'

# Where Pompom looks for git (core's GIT_DIRS, never the PATH), and the version its history needs
# (core's MIN_GIT).
GIT_DIRS='/usr/bin /usr/local/bin /home/linuxbrew/.linuxbrew/bin'
GIT_MIN_MAJOR=2 GIT_MIN_MINOR=41
OS_RELEASE=/etc/os-release
PROC_NET=/proc/net
SYSTEM=$(uname -s)
# Node 24, and so Pompom, runs on macOS 13.5 or later.
MACOS=$(sw_vers -productVersion 2>/dev/null || :)
XCODE_SELECT=/usr/bin/xcode-select
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
# How long Pompom is given to open (and to start) after an update, in seconds.
OPEN_WAIT=90
# Users and groups, read as Pompom's own start-up check reads them (own-group.ts in its core).
PASSWD=/etc/passwd GROUP=/etc/group NSSWITCH=/etc/nsswitch.conf
USERDB='/etc/userdb /run/userdb /run/host/userdb /usr/local/lib/userdb /usr/lib/userdb'
USERDB_SERVICES=/run/systemd/userdb
PYTHON=/usr/bin/python3
PROC=/proc
CONTAINER_MARKS='/.dockerenv /run/.containerenv /run/systemd/container'
FS_TYPE_PROGRAM=''

TTY_PATH=/dev/tty
# How long the install waits for search by meaning's optional question (seconds).
MEANING_DEADLINE=20
TEST_SOURCE='' TEST_ANSWER='' TEST_WIDTH=''
# >>> test only: the release build removes everything from here to the matching line, and refuses
# to make a script that still names these variables.
# POMPOM_INSTALL_TEST_SOURCE: a folder holding the archive, or an http:// address serving it, used
# instead of GitHub when testing a bundle built on this computer. Attestation is not checked then.
# POMPOM_INSTALL_TEST_GIT_DIRS and POMPOM_INSTALL_TEST_OS_RELEASE stand in for the system's git
# and its description, and POMPOM_INSTALL_TEST_ANSWER (yes or no) answers every question.
TEST_SOURCE=${POMPOM_INSTALL_TEST_SOURCE-}
if [ -n "$TEST_SOURCE" ]; then
  printf '%s\n' "TEST ONLY: installing from $TEST_SOURCE, not from GitHub." >&2
fi
GIT_DIRS=${POMPOM_INSTALL_TEST_GIT_DIRS-$GIT_DIRS}
OS_RELEASE=${POMPOM_INSTALL_TEST_OS_RELEASE-$OS_RELEASE}
TEST_ANSWER=${POMPOM_INSTALL_TEST_ANSWER-}
# POMPOM_INSTALL_TEST_WIDTH stands in for the window's width.
TEST_WIDTH=${POMPOM_INSTALL_TEST_WIDTH-}
# POMPOM_INSTALL_TEST_TTY stands in for /dev/tty, whichever way the suite is run.
TTY_PATH=${POMPOM_INSTALL_TEST_TTY-$TTY_PATH}
# POMPOM_INSTALL_TEST_MEANING_DEADLINE shortens the wait for a pompom that never answers.
MEANING_DEADLINE=${POMPOM_INSTALL_TEST_MEANING_DEADLINE-$MEANING_DEADLINE}
# POMPOM_INSTALL_TEST_PROC_NET stands in for /proc/net, where removal looks whether a port is free.
PROC_NET=${POMPOM_INSTALL_TEST_PROC_NET-$PROC_NET}
# POMPOM_INSTALL_TEST_SYSTEM (Linux or Darwin) and POMPOM_INSTALL_TEST_MACOS stand in for the
# system and the Mac's version, and POMPOM_INSTALL_TEST_XCODE_SELECT for Apple's xcode-select.
SYSTEM=${POMPOM_INSTALL_TEST_SYSTEM-$SYSTEM}
MACOS=${POMPOM_INSTALL_TEST_MACOS-$MACOS}
XCODE_SELECT=${POMPOM_INSTALL_TEST_XCODE_SELECT-$XCODE_SELECT}
LSREGISTER=${POMPOM_INSTALL_TEST_LSREGISTER-$LSREGISTER}
# POMPOM_INSTALL_TEST_OPEN_WAIT shortens how long Pompom is given to open after an update.
OPEN_WAIT=${POMPOM_INSTALL_TEST_OPEN_WAIT-$OPEN_WAIT}
# POMPOM_INSTALL_TEST_GROUP_FILES: a folder holding passwd, group, nsswitch.conf, userdb, services
# a python, a proc, a dockerenv mark and an fstype program (a path's file system type in hex), read
# instead of the system's users and groups.
if [ -n "${POMPOM_INSTALL_TEST_GROUP_FILES-}" ]; then
  PASSWD=$POMPOM_INSTALL_TEST_GROUP_FILES/passwd GROUP=$POMPOM_INSTALL_TEST_GROUP_FILES/group
  NSSWITCH=$POMPOM_INSTALL_TEST_GROUP_FILES/nsswitch.conf USERDB=$POMPOM_INSTALL_TEST_GROUP_FILES/userdb
  USERDB_SERVICES=$POMPOM_INSTALL_TEST_GROUP_FILES/services CONTAINER_MARKS=$POMPOM_INSTALL_TEST_GROUP_FILES/dockerenv
  # Without its own python, proc or fstype, the system's are used, so a test on Linux runs them.
  [ ! -e "$POMPOM_INSTALL_TEST_GROUP_FILES/python" ] || PYTHON=$POMPOM_INSTALL_TEST_GROUP_FILES/python
  [ ! -e "$POMPOM_INSTALL_TEST_GROUP_FILES/proc" ] || PROC=$POMPOM_INSTALL_TEST_GROUP_FILES/proc
  [ ! -e "$POMPOM_INSTALL_TEST_GROUP_FILES/fstype" ] || FS_TYPE_PROGRAM=$POMPOM_INSTALL_TEST_GROUP_FILES/fstype
fi
test_fetch() {
  case $TEST_SOURCE in
    /*)
      cp "$TEST_SOURCE/$1" "$2" 2>/dev/null || fail "no $1 in $TEST_SOURCE."
      return
      ;;
    http://*) url=$TEST_SOURCE/$1 ;;
    *) fail "the test source must be a folder or an http:// address." ;;
  esac
  if command -v curl >/dev/null 2>&1; then
    curl -fsS -o "$2" "$url" || fail "could not fetch $url."
  else
    wget -q -O "$2" "$url" || fail "could not fetch $url."
  fi
}
# <<< test only

# Lines as wide as this window at most, broken between words (a terminal breaks inside them), and
# whole where nobody reads them in a window. A line to copy stays whole: one set in by two spaces,
# one with a quotation mark, an option, sudo or a path (which may hold a space). pompom and its
# command stay together.
WIDTH=${TEST_WIDTH:-}
[ -n "$WIDTH" ] || WIDTH=$(stty size 2>/dev/null <"$TTY_PATH") || WIDTH=
WIDTH=${WIDTH#* }
case $WIDTH in '' | *[!0-9]*) WIDTH=0 ;; esac
command -v awk >/dev/null 2>&1 || WIDTH=0
wrapped() {
  if [ "$WIDTH" -lt 20 ]; then
    printf '%s\n' "$*"
    return
  fi
  printf '%s\n' "$*" | awk -v w="$WIDTH" '
    length($0) <= w || /^  / || /"/ || / --/ || /(^| )sudo / || /(^| )(~?\/|[A-Za-z]:\\)/ { print; next }
    {
      line = $1
      for (i = 2; i <= NF; i++)
        if ($(i - 1) == "pompom" || length(line) + 1 + length($i) <= w) line = line " " $i
        else { print line; line = $i }
      print line
    }'
}
# Output kept in a file stays whole; a question is always on the terminal (below).
say() { if [ -t 1 ] || [ -n "$TEST_WIDTH" ]; then wrapped "$*"; else printf '%s\n' "$*"; fi; }
NOT_DONE='Pompom was not installed'
fail() {
  if [ -t 2 ]; then wrapped "$NOT_DONE: $*" >&2; else printf '%s: %s\n' "$NOT_DONE" "$*" >&2; fi
  exit 1
}

# A yes or no from the user at the terminal, even when this script arrives on standard input.
# With nobody to ask, the answer is no. ask_yes is for the usual answer: Return alone says yes.
ask() {
  if [ -n "$TEST_ANSWER" ]; then
    say "$1 [y/N] $TEST_ANSWER"
    [ "$TEST_ANSWER" = yes ]
    return
  fi
  if ! (exec </dev/tty) 2>/dev/null; then return 1; fi
  printf '%s ' "$(wrapped "$1 [y/N]")" >/dev/tty
  read -r answer </dev/tty || return 1
  case $answer in [yY] | [yY][eE][sS]) return 0 ;; *) return 1 ;; esac
}
ask_yes() {
  if [ -n "$TEST_ANSWER" ]; then
    say "$1 [Y/n] $TEST_ANSWER"
    [ "$TEST_ANSWER" = yes ]
    return
  fi
  if ! (exec </dev/tty) 2>/dev/null; then return 1; fi
  printf '%s ' "$(wrapped "$1 [Y/n]")" >/dev/tty
  read -r answer </dev/tty || return 1
  case $answer in '' | [yY] | [yY][eE][sS]) return 0 ;; *) return 1 ;; esac
}

# For an answer that is kept (search by meaning's file): sets answered to yes, no, or nothing when
# nobody could be asked or the terminal closed (Ctrl-D), so a failure to ask is never kept as a no.
ask_kept() {
  answered=
  if [ -n "$TEST_ANSWER" ]; then
    say "$1 [Y/n] $TEST_ANSWER"
    [ "$TEST_ANSWER" = yes ] && answered=yes || answered=no
    return 0
  fi
  if ! (exec <"$TTY_PATH") 2>/dev/null; then return 0; fi
  if [ "$TTY_PATH" = /dev/tty ]; then printf '%s ' "$(wrapped "$1 [Y/n]")" >/dev/tty; else printf '%s ' "$(wrapped "$1 [Y/n]")"; fi
  read -r answer <"$TTY_PATH" || return 0
  case $answer in '' | [yY] | [yY][eE][sS]) answered=yes ;; *) answered=no ;; esac
}

# Runs a command for at most $1 seconds with its output in the file $2, and stops it sooner if that
# grows past 64 KB: an optional step never holds the install up nor fills the disk. The output goes
# to a file, not a pipe, so nothing left running can keep the install waiting for its end. The
# launcher execs Node, so its own pid is the whole of it.
with_deadline() {
  limit=$1
  into=$2
  shift 2
  "$@" >"$into" &
  child=$!
  (
    i=0
    while [ "$i" -lt "$limit" ]; do
      sleep 1
      i=$((i + 1))
      kill -0 "$child" 2>/dev/null || exit 0
      [ "$(wc -c <"$into" 2>/dev/null || echo 0)" -le 65536 ] || break
    done
    kill -TERM "$child" 2>/dev/null
    sleep 2
    kill -KILL "$child" 2>/dev/null
  ) >/dev/null 2>&1 &
  watcher=$!
  wait "$child" && status=0 || status=$?
  kill "$watcher" 2>/dev/null || :
  wait "$watcher" 2>/dev/null || :
  return $status
}

quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

usage() {
  say "Install or update Pompom $VERSION for you alone, in ~/.local/share/pompom."
  say ""
  say "  sh install.sh               install, or update to this version"
  say "  sh install.sh --init        and then set up your notebook (pompom init)"
  say "  sh install.sh --no-open     after an update, leave Pompom closed (it opens by default)"
  say "  sh install.sh --from DIR    install from a folder holding this release's archive"
  say "  sh install.sh --rollback    go back to this version when a newer one is installed"
  say "  sh install.sh --uninstall   remove Pompom; your notes and records are kept"
  say ""
  say "Fetched in one line, always over HTTPS:"
  say "  curl --proto '=https' --tlsv1.2 -fsSL https://withpompom.com/install.sh | sh"
}

INIT=ask
OPEN_AFTER=yes
ACTION=install
FROM=''
ROLLBACK=no
while [ $# -gt 0 ]; do
  case $1 in
    --init) INIT=yes ;;
    --no-init) INIT=no ;;
    --no-open) OPEN_AFTER=no ;;
    --rollback) ROLLBACK=yes ;;
    --uninstall) ACTION=uninstall NOT_DONE='Pompom was not removed' ;;
    --from)
      [ $# -gt 1 ] || fail "--from needs a folder."
      FROM=$2
      shift
      ;;
    --from=*) FROM=${1#--from=} ;;
    -h | --help)
      usage
      exit 0
      ;;
    *) fail "unknown option $1 (try --help)" ;;
  esac
  shift
done
if [ -n "$FROM" ]; then
  [ -d "$FROM" ] || fail "$FROM is not a folder."
  FROM=$(CDPATH='' cd -- "$FROM" && pwd -P) || fail "$FROM cannot be opened."
fi

[ "$(id -u)" != 0 ] || fail "run this as yourself, not as root: Pompom is installed for one person."
if [ -z "${HOME-}" ] || [ ! -d "$HOME" ]; then fail "your home folder (HOME) is not set."; fi
case $HOME in /*) ;; *) fail "your home folder (HOME) is not a full path: $HOME" ;; esac
case $SYSTEM in
  Linux) OS=linux ;;
  Darwin) OS=darwin ;;
  *) fail "this script is for Linux and macOS, not $SYSTEM." ;;
esac

BIN_DIR=$HOME/.local/bin
LINK=$BIN_DIR/pompom
if [ $OS = darwin ]; then
  # Pompom's machine folder on a Mac (core's machineDir), and launchd's folder for login agents.
  DATA="$HOME/Library/Application Support/Pompom"
  UNITS=$HOME/Library/LaunchAgents
else
  case ${XDG_DATA_HOME-} in
    /*) DATA_BASE=$XDG_DATA_HOME ;;
    *) DATA_BASE=$HOME/.local/share ;;
  esac
  DATA=$DATA_BASE/pompom
  case ${XDG_CONFIG_HOME-} in
    /*) UNITS=$XDG_CONFIG_HOME/systemd/user ;;
    *) UNITS=$HOME/.config/systemd/user ;;
  esac
fi

# ---------------------------------------------------------------------------------------------
# Removing Pompom: the login service, the versions, the links. Never the notes; Pompom's records
# (its cache, history of changes and logs) only when you say so.

# The notebook this person set up, from Pompom's machine settings (config.json), if any.
registered_vault() {
  [ -f "$DATA/config.json" ] || return 0
  sed -n 's/^[[:space:]]*"defaultVault":[[:space:]]*"\(.*\)",\{0,1\}[[:space:]]*$/\1/p' "$DATA/config.json" | head -n 1
}

# Whether a path holds notes, and so must never be removed: the notebook set up here, a vault's
# mark, a git repository or a markdown file anywhere in it, in any case (Pompom reads Today.MD as a
# note), except the markdown files of the packages Pompom ships. What cannot be looked through
# counts as holding notes.
holds_notes() {
  if [ -n "$VAULT" ]; then
    case $VAULT/ in "$1"/*) return 0 ;; esac
  fi
  notes=$(find "$1" \( -iname pompom.yaml -o -iname .git -o -iname '*.md' \) -print 2>/dev/null) || return 0
  [ -n "$notes" ] || return 1
  # The packages Pompom ships (lib/node_modules) carry README.md files of their own: not notes, or
  # every old version would be kept and said to hold notes (Air, 23 November 2026). A
  # notebook's own marks (pompom.yaml, .git) count wherever they are, as in install.ps1. A name
  # split by a line break no longer starts with the folder, so it counts as notes.
  printf '%s\n' "$notes" | (
    while IFS= read -r found; do
      case $found in
        "$1"/lib/node_modules/*)
          case ${found##*/} in [Pp][Oo][Mm][Pp][Oo][Mm].[Yy][Aa][Mm][Ll] | .[Gg][Ii][Tt]) exit 0 ;; esac ;;
        *) exit 0 ;;
      esac
    done
    exit 1
  )
}

# Remove one of Pompom's own parts, unless it holds notes; then it is kept, and said. Installing
# applies the same rule to the versions it replaces or removes.
KEPT='' VAULT=''
# An update trial's own files end in its 16 hex digits (a count in the service's name after them):
# matched whole, so a file of yours that only begins the same way is never taken for one.
TRIAL_ID='[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
# A login service's name ends in twelve of them (local.pompom.<id> on a Mac, pompom-<id> on Linux), and
# so does the count its keeper makes: never a file of yours whose name only begins like one.
SERVICE_ID='[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
remove_part() {
  [ -e "$1" ] || [ -L "$1" ] || return 0
  if [ ! -L "$1" ] && holds_notes "$1"; then
    KEPT="$KEPT${KEPT:+ }$(quote "$1")"
    return 0
  fi
  rm -rf "$1"
}

# What a TCP port is, from the kernel's own tables: held (something listens on it, on any
# address), free, or unknown (the tables cannot be read).
port_state() {
  hex=$(printf '%04X' "$1")
  # The IPv4 table must be read; the IPv6 one may be absent (IPv6 off) but, if there, must be read
  # too. Anything not read, or an awk that fails, makes the answer unknown, never free (Codex).
  [ -r "$PROC_NET/tcp" ] || { say unknown; return; }
  for table in "$PROC_NET/tcp" "$PROC_NET/tcp6"; do
    if [ "$table" = "$PROC_NET/tcp6" ] && [ ! -e "$table" ]; then continue; fi
    [ -r "$table" ] || { say unknown; return; }
    # Under set -e a bare failing command would end this function's subshell with no answer, read
    # as free: the status is taken in an if, where set -e does not act.
    if awk -v p=":$hex" 'NR > 1 && $4 == "0A" && toupper(substr($2, length($2) - 4)) == p { held = 1 }
      END { exit held ? 0 : 1 }' "$table"; then
      say held
      return
    else
      rc=$?
    fi
    [ "$rc" -eq 1 ] || { say unknown; return; }
  done
  say free
}

# Stop Pompom's login services and their sockets, then make sure they stopped and their ports are
# free. Anything less and nothing is removed: deleting a running Pompom's program and records from
# under it would leave it writing into what is gone.
stop_services() {
  no_bus="your login services could not be stopped or checked from here: this session cannot reach your systemd user session (as over SSH). Nothing was removed. Run this again from your desktop session, or run this line here first, then the same uninstall again:
  export XDG_RUNTIME_DIR=/run/user/$(id -u)"
  command -v systemctl >/dev/null 2>&1 || fail "$no_bus"
  systemctl --user show-environment >/dev/null 2>&1 || fail "$no_bus"
  for name in $NAMES; do
    # Stopping waits for Pompom to finish what it is writing.
    systemctl --user stop "$name.socket" "$name.service" >/dev/null 2>&1 || true
    for u in "$name.socket" "$name.service"; do
      state=$(systemctl --user is-active "$u" 2>/dev/null) || :
      case $state in
        inactive | failed | unknown) ;;
        '') fail "$no_bus" ;;
        *) fail "$u is still $state after being asked to stop. Nothing was removed. Try again in a moment, or see: systemctl --user status $u" ;;
      esac
    done
  done
  for port in $PORTS; do
    case $(port_state "$port") in
      held) fail "something still listens on Pompom's port $port after its service stopped. Nothing was removed. See what does with: ss -ltnp 'sport = :$port'" ;;
      free) ;;
      *) fail "could not check that Pompom's port $port is free (the kernel's port tables in $PROC_NET cannot be read). Nothing was removed." ;;
    esac
  done
}

# On a Mac: launchd's agents for Pompom (local.pompom.<12 hex>), each stopped with bootout, which
# waits for Pompom to finish what it is writing; then each must be gone from launchd, and nothing
# may listen on its port (lsof). Anything less and nothing is removed, as on Linux.
mac_port_state() {
  command -v lsof >/dev/null 2>&1 || { say unknown; return; }
  # lsof says 1 both when it finds nothing and on some errors: free only when it said nothing at
  # all, on either output (Codex). -t turns warnings off, so +w after it turns them back on.
  if out=$(lsof -nP -iTCP:"$1" -sTCP:LISTEN -t +w 2>&1); then
    if [ -n "$out" ]; then say held; else say unknown; fi
  else
    rc=$?
    if [ "$rc" -eq 1 ] && [ -z "$out" ]; then say free; else say unknown; fi
  fi
}
# Whether launchd still has an agent: yes, no (it says it cannot find it), or unknown (anything
# else, as a domain this session cannot reach), which removes nothing.
agent_state() {
  if out=$(launchctl print "$1" 2>&1); then
    say yes
  else
    case $out in
      *"Could not find service"*) say no ;;
      *) say unknown ;;
    esac
  fi
}
stop_agents() {
  domain=gui/$(id -u)
  for label in $NAMES; do
    launchctl bootout "$domain/$label" >/dev/null 2>&1 || true
  done
  for label in $NAMES; do
    tries=0
    while :; do
      case $(agent_state "$domain/$label") in
        no) break ;;
        yes) ;;
        *) fail "could not ask launchd whether $label has stopped (as over SSH, without the desktop session). Nothing was removed. Run this again in Terminal on this Mac." ;;
      esac
      tries=$((tries + 1))
      [ $tries -le 60 ] || fail "$label is still running after being asked to stop. Nothing was removed. Try again in a moment."
      sleep 0.5
    done
  done
  for port in $PORTS; do
    case $(mac_port_state "$port") in
      held) fail "something still listens on Pompom's port $port after its service stopped. Nothing was removed. See what does with: lsof -nP -iTCP:$port -sTCP:LISTEN" ;;
      free) ;;
      *) fail "could not check that Pompom's port $port is free (lsof could not be run). Nothing was removed." ;;
    esac
  done
}
# The Dock app's window copy told to quit before its server is booted out (docs/dock-step2-plan.md,
# 2.7), so it never comes back to a server that is going for good. Each server is asked over its
# control socket, which also clears the hashes the copy would come back with, for at most 10
# seconds in all; the copy asks its page, and the user only if words are unsaved. When no server answers,
# the copy, if it runs, is sent macOS's own Quit by its bundle id, which asks the same way. Then the
# hashes go from every cache here. Nothing of this stops the removal.
quit_window_copy() {
  answered=''
  # 10 seconds for every server and macOS's own Quit together, not each (Opus, Codex); the servers
  # at most 6 of them, so a server that hangs never leaves the Quit no time (Codex; 17 November
  # 2026: "a").
  now=$(date +%s)
  until=$((now + 10))
  servers_until=$((now + 6))
  for socket in "$DATA"/run/*.sock; do
    [ -S "$socket" ] || continue
    command -v curl >/dev/null 2>&1 || break
    left=$((servers_until - $(date +%s)))
    [ "$left" -gt 0 ] || break
    # Only a server that had the copy counts as an answer: another vault's says "none" at once,
    # which tells nothing of the copy, whose own server may be down (Codex, Fable, 2.8).
    reply=$(curl --noproxy '*' --unix-socket "$socket" --max-time "$left" -fsS --proto '=http' -X POST \
      -H 'content-type: application/json' --data '{}' pompom/control/window/quit 2>/dev/null) || reply=''
    case $reply in *'"copy":"quit"'* | *'"copy":"kept"'*) answered=yes ;; esac
  done
  # with_deadline may take two seconds past its limit to end what it runs.
  left=$((until - $(date +%s) - 2))
  if [ -z "$answered" ] && [ "$left" -gt 0 ] && command -v osascript >/dev/null 2>&1; then
    # Asked only when it runs: naming an app that does not run would start it.
    with_deadline "$left" /dev/null osascript \
      -e 'if application id "local.pompom.app" is running then' \
      -e "with timeout of $left seconds" \
      -e 'tell application id "local.pompom.app" to quit' \
      -e 'end timeout' \
      -e 'end if' 2>/dev/null || :
  fi
  # Only Pompom's own caches here (16 hex characters), never through a link to a folder elsewhere
  # (Codex).
  [ -d "$DATA/vaults" ] && [ ! -L "$DATA/vaults" ] || return 0
  for cache in "$DATA"/vaults/*; do
    case ${cache##*/} in [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;; *) continue ;; esac
    [ -d "$cache" ] && [ ! -L "$cache" ] || continue
    [ ! -L "$cache/window-attach.json" ] || continue
    rm -f "$cache/window-attach.json"
    # Not window-retiring.json: a copy keeping unsaved words may still run, and the record keeps a
    # reinstalled server from starting a second beside it; the server drops it once that copy has
    # gone, and it goes with the caches when the records are deleted (6.5).
  done
}
uninstall_agents() {
  NAMES='' PORTS=''
  for plist in "$UNITS"/local.pompom.*.plist; do
    [ -f "$plist" ] || continue
    label=$(basename "$plist" .plist)
    case $label in local.pompom.[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;; *) continue ;; esac
    NAMES="$NAMES $label"
    port=$(sed -n '/<key>SockServiceName<\/key>/{n;s/^[[:space:]]*<string>\([0-9][0-9]*\)<\/string>[[:space:]]*$/\1/p;}' "$plist" | head -n 1) || :
    [ -z "$port" ] || PORTS="$PORTS $port"
  done
  # launchd asked first, so a stop that cannot happen (as over SSH) never quits the copy or clears
  # its hashes before saying nothing was removed (Fable, 2.8).
  for label in $NAMES; do
    case $(agent_state "gui/$(id -u)/$label") in
      yes | no) ;;
      *) fail "could not ask launchd whether $label is running (as over SSH, without the desktop session). Nothing was removed. Run this again in Terminal on this Mac." ;;
    esac
  done
  quit_window_copy
  [ -n "$NAMES" ] || return 0
  stop_agents
}

# The login services' files go only once nothing is found running, so a refusal after the stop
# leaves them in place, as "Nothing was removed" says (Codex).
remove_services() {
  [ -n "$NAMES" ] || return 0
  if [ $OS = darwin ]; then
    for label in $NAMES; do rm -f "$UNITS/$label.plist"; done
  else
    for name in $NAMES; do
      systemctl --user disable "$name.socket" "$name.service" >/dev/null 2>&1 || true
      rm -f "$UNITS/$name.service" "$UNITS/$name.socket"
      systemctl --user reset-failed "$name.socket" "$name.service" >/dev/null 2>&1 || true
    done
    systemctl --user daemon-reload >/dev/null 2>&1 || true
  fi
  say "Pompom has stopped, and no longer starts by itself."
}

# The entry is judged while its target is still there: removing the app first loses that proof.
remove_applications_entry() {
  entry="$HOME/Applications/Pompom.app"
  # Never remove through a replacement Applications folder.
  [ ! -L "$HOME/Applications" ] && [ -d "$HOME/Applications" ] || return 0
  [ -e "$entry" ] || [ -L "$entry" ] || return 0
  helper="$DATA/bin/pompom-alias"
  if [ ! -L "$DATA/bin" ] && [ ! -L "$helper" ] && [ -x "$helper" ]; then
    "$helper" remove "$entry" "$DATA/Pompom.app" "$DATA" || say "Left ~/Applications/Pompom.app as it is: it could not be identified as Pompom's entry."
    return 0
  fi
  # If the alias helper could not be built, the fallback is a symbolic link. Resolve its
  # existing parents before judging a dangling target; a folder link must not lead us outside.
  if [ -L "$entry" ]; then
    target=$(readlink "$entry") || return 0
    case $target in /*) ;; *) target="$HOME/Applications/$target" ;; esac
    if [ -e "$target" ]; then
      if [ "$target" -ef "$DATA/Pompom.app" ]; then
        rm -f "$entry" && say "Removed ~/Applications/Pompom.app."
        return 0
      fi
    else
      parent=$(dirname "$target") tail=/$(basename "$target")
      while [ ! -e "$parent" ] && [ ! -L "$parent" ] && [ "$parent" != / ]; do
        tail=/$(basename "$parent")$tail
        parent=$(dirname "$parent")
      done
      # Dot parts after a missing folder cannot prove where a link goes.
      case $tail in */../*|*/..|*/./*|*/.) tail='' ;; esac
      if [ -n "$tail" ] && [ -d "$parent" ] && [ ! -L "$target" ]; then
        resolved=$(cd "$parent" && pwd -P)$tail
        machine=$(cd "$DATA" && pwd -P)
        case $resolved in
          "$machine"/*) rm -f "$entry" && say "Removed ~/Applications/Pompom.app."; return 0 ;;
        esac
      fi
    fi
  fi
  say "Left ~/Applications/Pompom.app as it is: it could not be identified as Pompom's entry."
}

# On a Mac, the Pompom app (docs/markdown-reader-step3-plan.md, Removal), while its program and the
# CLI are still here, in this order: the Markdown app Pompom replaced put back; the permissions macOS
# gave Pompom's bundle ids reset, while the app is there to name them; the app unregistered; then
# the app, its signing keychain and the keychain's password removed. Each step that fails is named
# and the rest go on. Only what Pompom made, each by name.
remove_mac_app() {
  app="$DATA/Pompom.app"
  remove_applications_entry
  if [ -f "$DATA/default-app.json" ]; then
    # The CLI's own words, type by type: what it put back and what is left to Finder's Get Info.
    if [ -x "$DATA/current/bin/pompom" ] && restored=$("$DATA/current/bin/pompom" default-app restore </dev/null 2>/dev/null); then
      say "$restored"
    elif [ -x "$app/Contents/MacOS/Pompom" ] && "$app/Contents/MacOS/Pompom" --restore-default --from-record </dev/null; then
      :
    else
      say "Could not put back the app that opened Markdown files before Pompom: choose one in Finder, Get Info, Open with."
    fi
  fi
  if [ -d "$app" ] && [ ! -L "$app" ]; then
    # The ids macOS gives permissions to; pompom-peer is not an app and is given none.
    for id in local.pompom.app local.pompom.service local.pompom.notifier; do
      tccutil reset All "$id" >/dev/null 2>&1 || say "Could not reset what macOS allowed $id; see System Settings, Privacy and Security."
    done
    [ ! -x "$LSREGISTER" ] || "$LSREGISTER" -u "$app" >/dev/null 2>&1 || say "Could not unregister $app from macOS."
    remove_part "$app" || say "Could not remove $app."
    say "Removed the Pompom app. Permissions macOS gave the program pompom-launcher before it was in the app are in System Settings, Privacy and Security, under Files and Folders."
  fi
  # The notifier's old place: a link into the app, or a real folder an older Pompom built there.
  # Never through a folder above it that is a link: that would lead out of Pompom's folder (Codex).
  old="$DATA/Notifier/Pompom.app"
  if [ -L "$DATA/Notifier" ]; then
    :
  elif [ -L "$old" ]; then
    rm -f "$old" || say "Could not remove $old."
  elif [ -d "$old" ]; then
    [ ! -x "$LSREGISTER" ] || "$LSREGISTER" -u "$old" >/dev/null 2>&1 || :
    remove_part "$old" || say "Could not remove $old."
  fi
  # The Dock app's window: its kept state, the user's kept Quit (6.1) and its staging folder (4.2).
  for part in "$DATA/window-state.json" "$DATA/window-quit.json" "$DATA/window-staging" "$DATA/app.json" "$DATA/bin/pompom-swap" "$DATA/bin/pompom-swap.version" \
    "$DATA/bin/pompom-alias" "$DATA/bin/pompom-alias.version" "$DATA/.app-lock" \
    "$DATA/.app-lock.takeover" "$DATA"/.app-lock.takeover.gone-* "$DATA/app.json.next" "$DATA"/.app-build-* "$DATA"/Notifier/Pompom.app.old-*; do
    [ -e "$part" ] || [ -L "$part" ] || continue
    case $part in
      "$DATA"/bin/*) [ ! -L "$DATA/bin" ] || continue ;;
      "$DATA"/Notifier/*) [ ! -L "$DATA/Notifier" ] || continue ;;
    esac
    remove_part "$part" || say "Could not remove $part."
  done
  # The launcher's link into the app goes; a launcher built alone (no app) is the keeper's, kept.
  if [ ! -L "$DATA/bin" ] && [ -L "$DATA/bin/pompom-launcher" ]; then
    rm -f "$DATA/bin/pompom-launcher" "$DATA/bin/pompom-launcher.version" || say "Could not remove $DATA/bin/pompom-launcher."
  fi
  # The signing keychain and its password, named from this folder's real path as Pompom names it,
  # whether or not the app was ever built.
  account="signing-keychain-$(printf '%s' "$(cd "$DATA" && pwd -P)/signing" | shasum -a 256 | cut -c1-12)"
  if [ -d "$DATA/signing" ] && [ ! -L "$DATA/signing" ]; then
    remove_part "$DATA/signing" || say "Could not remove Pompom's signing keychain in $DATA/signing."
  fi
  security delete-generic-password -s Pompom -a "$account" >/dev/null 2>&1 || :
}

# Linux (step 4, part 3): the Markdown app Pompom replaced put back while the CLI is here, then
# the desktop entry and icons removed, each only while still Pompom's: the entry by its
# X-Pompom-Install key, each icon by the hash Pompom recorded when it wrote it, so an entry made by
# hand or an icon replaced since stays. With no CLI, the default may still name Pompom; said.
remove_linux_desktop() {
  share=${XDG_DATA_HOME:-$HOME/.local/share}
  case $share in /*) ;; *) share=$HOME/.local/share ;; esac
  # As Pompom joins it: no slash at the end, so the recorded places match (Claude review).
  while [ "$share" != / ] && [ "${share%/}" != "$share" ]; do share=${share%/}; done
  if [ -f "$DATA/default-app.json" ]; then
    if [ -x "$DATA/current/bin/pompom" ] && restored=$("$DATA/current/bin/pompom" default-app restore </dev/null 2>/dev/null); then
      say "$restored"
    else
      say "Could not put back the app that opened Markdown files before Pompom: your desktop will ask which app to use next time."
    fi
  fi
  # Each file only in its own place: no folder on the way a link elsewhere (Codex review).
  share_real=$(cd "$share" 2>/dev/null && pwd -P) || share_real=''
  in_place() { # <file> <its folder below $share>
    [ -n "$share_real" ] && [ "$(cd "${1%/*}" 2>/dev/null && pwd -P)" = "$share_real/$2" ]
  }
  entry="$share/applications/pompom.desktop"
  # The key only in the entry's own group, as Pompom reads it (Codex review).
  if [ -f "$entry" ] && [ ! -L "$entry" ] && in_place "$entry" applications &&
    awk '/^\[/ { g = $0; sub(/[[:space:]]+$/, "", g); next } g == "[Desktop Entry]" && /^X-Pompom-Install[[:space:]]*=/ { f = 1 } END { exit !f }' "$entry"; then
    if rm -f "$entry"; then
      # Open With forgets it too, where the system has desktop-file-utils' tool.
      if command -v update-desktop-database >/dev/null 2>&1; then
        update-desktop-database "$share/applications" >/dev/null 2>&1 || :
      fi
    else
      say "Could not remove $entry."
    fi
  fi
  record="$DATA/linux-desktop.json"
  [ -f "$record" ] || return 0
  if command -v sha256sum >/dev/null 2>&1; then
    hash_of() { sha256sum "$1" | cut -d' ' -f1; }
  elif command -v shasum >/dev/null 2>&1; then
    hash_of() { shasum -a 256 "$1" | cut -d' ' -f1; }
  else
    say "Left Pompom's icons in $share/icons, since this system has no sha256sum to tell them from others."
    return 0
  fi
  sed -n 's/^[[:space:]]*"\([^"\\]*\)":[[:space:]]*"\([0-9a-f]\{64\}\)",\{0,1\}[[:space:]]*$/\2 \1/p' "$record" |
    while read -r hash icon; do
      # Only Pompom's own places: a record changed by hand names nothing else.
      case $icon in
        "$share"/icons/hicolor/48x48/apps/pompom.png | "$share"/icons/hicolor/128x128/apps/pompom.png | \
          "$share"/icons/hicolor/256x256/apps/pompom.png | "$share"/icons/hicolor/scalable/apps/pompom.svg) ;;
        *) continue ;;
      esac
      rel=${icon#"$share"/}
      [ -f "$icon" ] && [ ! -L "$icon" ] && in_place "$icon" "${rel%/*}" || continue
      [ "$(hash_of "$icon")" = "$hash" ] || continue
      rm -f "$icon" || say "Could not remove $icon."
    done
}

uninstall() {
  VAULT=$(registered_vault)
  NAMES='' PORTS=''
  # Whether Pompom is running is checked with ps, before anything is stopped or removed. A small
  # system (a container, a minimal install) may have none: say what is missing.
  command -v ps >/dev/null 2>&1 || fail "could not check whether Pompom is running, since this system has no ps command (on Fedora: sudo dnf install procps-ng; on Debian or Ubuntu: sudo apt install procps). Nothing was removed."
  { ps -Ao pid= && ps -Ao command; } >/dev/null 2>&1 || fail "could not check whether Pompom is running (this system's ps does not list processes as Pompom asks). Nothing was removed."
  if [ $OS = darwin ]; then
    uninstall_agents
  else
    for unit in "$UNITS"/pompom-*.service; do
      [ -f "$unit" ] || continue
      name=$(basename "$unit" .service)
      case $name in pompom-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;; *) continue ;; esac
      NAMES="$NAMES $name"
      port=$(sed -n 's/^ListenStream=127\.0\.0\.1:\([0-9][0-9]*\)[[:space:]]*$/\1/p' "$UNITS/$name.socket" 2>/dev/null | head -n 1) || :
      [ -z "$port" ] || PORTS="$PORTS $port"
    done
    [ -z "$NAMES" ] || stop_services
  fi
  # The server records its PID beside the records it opens, however its program was launched.
  # Use the process list only for liveness, never to guess a Node script's name. A stale record
  # whose PID has been reused is conservatively kept too. Unreadable records refuse removal.
  live_pids=$(ps -Ao pid= 2>/dev/null) || fail "could not check whether Pompom is running. Nothing was removed."
  for record in "$DATA"/vaults/*/server.json; do
    [ -e "$record" ] || continue
    pid=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\([1-9][0-9]*\)[[:space:]]*[,}].*/\1/p' "$record") || fail "could not read $record. Nothing was removed."
    case $pid in '' | *[!0-9]*) fail "could not read the server PID in $record. Nothing was removed." ;; esac
    if printf '%s\n' "$live_pids" | awk -v pid="$pid" '$1 == pid { found = 1 } END { exit !found }'; then
      fail "Pompom is still running: stop it with Ctrl-C in its window, then run this again. Nothing was removed."
    fi
  done
  # A server using a separately placed cache still has its control socket in this records folder.
  for socket in "$DATA"/run/*.sock; do
    [ -S "$socket" ] || continue
    command -v curl >/dev/null 2>&1 || fail "could not check Pompom's socket ($socket): curl is missing. Nothing was removed."
    if curl --noproxy '*' --unix-socket "$socket" --max-time 3 -fsS --proto '=http' pompom/api/status >/dev/null 2>&1; then
      fail "Pompom is still running: stop it with Ctrl-C in its window, then run this again. Nothing was removed."
    else
      result=$?
      # Only a connection refused proves this socket stale. A timeout or an unexpected answer
      # does not prove the server stopped.
      [ "$result" = 7 ] || fail "could not check Pompom's socket ($socket). Nothing was removed."
    fi
  done
  # And by its command line too, for a server started by hand whose records and socket both lie
  # outside this folder (POMPOM_HOME and a cache elsewhere): its program is still here.
  procs=$(ps -Ao command 2>/dev/null) || fail "could not check whether Pompom is running. Nothing was removed."
  if printf '%s\n' "$procs" |
    awk -v p="$DATA/versions/" '$1 !~ /(^|\/)awk$/ && ((index($0, p) && /lib\/main\.js/) || /pompom[^ ]* serve( |$)/) { f = 1 } END { exit !f }'; then
    fail "Pompom is still running (started with pompom serve, perhaps): stop it with Ctrl-C in its window, then run this again. Nothing was removed."
  fi
  remove_services
  [ $OS != darwin ] || remove_mac_app
  [ $OS != linux ] || remove_linux_desktop
  # Pompom's own certificate out of this computer's trust first, while its program is here to do
  # it (Codex: removing the program left it trusted). If that fails, its records are kept.
  HTTPS_LEFT=''
  if [ -e "$DATA/https.json" ] || [ -d "$DATA/https" ]; then
    if [ -x "$DATA/current/bin/pompom" ]; then
      # This install's own records, whatever folder the terminal names for another.
      POMPOM_HOME="$DATA" "$DATA/current/bin/pompom" https remove </dev/null || HTTPS_LEFT=yes
    else
      HTTPS_LEFT=yes
    fi
  fi
  if [ -L "$LINK" ] && [ "$(readlink "$LINK")" = "$DATA/current/bin/pompom" ]; then rm -f "$LINK"; fi
  if [ -L "$DATA/current" ]; then rm -f "$DATA/current"; fi
  # Each version on its own, as install.ps1 does, so the packages' own READMEs in one are not taken
  # for notes (the whole folder's lib/node_modules is not a version's).
  if [ -d "$DATA/versions" ] && [ ! -L "$DATA/versions" ]; then
    for v in "$DATA/versions"/* "$DATA/versions"/.[!.]*; do
      [ -e "$v" ] || [ -L "$v" ] || continue
      remove_part "$v"
    done
    rmdir "$DATA/versions" 2>/dev/null || true
  else
    remove_part "$DATA/versions"
  fi
  remove_part "$DATA/bin/pompom-keeper-systemd"
  remove_part "$DATA/bin/pompom-keeper"
  say "Removed Pompom's program from $DATA."
  say "Your notes are where they were: Pompom never removes a notebook."
  if [ -d "$DATA" ] && [ ! -L "$DATA" ]; then
    say "Pompom's records (its search index, recent versions of your notes, captures not yet kept, logs) are in $DATA."
    if ask "Delete those records too? Your notes are not touched."; then
      # Only the parts Pompom makes there, each by name; anything else is left.
      for part in "$DATA"/vaults/*; do
        case ${part##*/} in
          [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f] | \
            [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f].other-vault-*)
            remove_part "$part"
            ;;
        esac
      done
      for part in "$DATA"/bin "$DATA"/logs "$DATA"/run "$DATA"/locks "$DATA"/grants "$DATA"/captures "$DATA"/port.json \
        "$DATA"/https "$DATA"/https.json "$DATA"/Notifier "$DATA"/default-app.json "$DATA"/linux-desktop.json "$DATA"/update.json "$DATA"/update-state.json "$DATA"/update-trial "$DATA"/update-count-$TRIAL_ID-local.pompom.$SERVICE_ID "$DATA"/update-count-$TRIAL_ID-pompom-$SERVICE_ID "$DATA"/update-back-$TRIAL_ID "$DATA"/update-proven-$TRIAL_ID "$DATA"/local-name.json \
        "$DATA"/config.json "$DATA"/config.json.* "$DATA"/.install-lock "$DATA"/.install-lock-taking* "$DATA"/.install.*; do
        # What finding Pompom's certificate again needs stays, if taking it out failed.
        case $part in "$DATA"/https | "$DATA"/https.json) [ -z "$HTTPS_LEFT" ] || continue ;; esac
        remove_part "$part"
      done
      rmdir "$DATA/vaults" 2>/dev/null || true
      if rmdir "$DATA" 2>/dev/null; then
        say "Deleted $DATA."
      else
        say "Deleted Pompom's records. Left in $DATA what is not Pompom's own:"
        ls -A "$DATA"
      fi
    else
      say "Kept $DATA. Delete it yourself when you no longer want them."
    fi
  fi
  if [ -n "$HTTPS_LEFT" ]; then
    if [ $OS = darwin ]; then store='your Keychain'; else store='your keyring'; fi
    say "Pompom's own certificate or its key may still be on this computer. To take them out: if $store is locked, unlock it; then install Pompom again, run pompom doctor --fix, and uninstall it again."
    if [ -d "$DATA" ]; then say "Keep $DATA until then: it says what to take out."; fi
  fi
  if [ -n "$KEPT" ]; then
    say "Kept, because they hold notes (a notebook, markdown files or a git repository): $KEPT"
  fi
  if [ $OS = darwin ]; then
    if grep -q '# added by Pompom$' /etc/hosts 2>/dev/null; then
      say "Up to two lines marked \"added by Pompom\" stay in /etc/hosts, for any other account on this Mac. To take them out: sudo sed -i '' '/# added by Pompom\$/d' /etc/hosts"
    fi
    say "Any model key you gave Pompom stays in your Keychain, under Pompom, until you remove it there."
  else
    say "Any model key you gave Pompom stays in your keyring, under Pompom, until you remove it there."
  fi
}

if [ $ACTION = uninstall ]; then
  uninstall
  exit 0
fi

# ---------------------------------------------------------------------------------------------
# Installing.

case $VERSION$REPO$SOURCE$SHA256_LINUX_X64$SHA256_LINUX_ARM64$SHA256_DARWIN_X64$SHA256_DARWIN_ARM64 in
  *@*) fail "this is the template of the script, not a release's copy." ;;
esac

machine=$(uname -m)
KIND=''
# A shell under Rosetta on an Apple silicon Mac says x86_64; the Mac's own processor is wanted.
if [ $OS = darwin ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || :)" = 1 ]; then machine=arm64; fi
case $OS:$machine in
  linux:x86_64 | linux:amd64) ARCH=x64 SUM=$SHA256_LINUX_X64 ;;
  linux:aarch64 | linux:arm64) ARCH=arm64 SUM=$SHA256_LINUX_ARM64 ;;
  darwin:x86_64) ARCH=x64 SUM=$SHA256_DARWIN_X64 KIND='an Intel Mac' ;;
  darwin:arm64) ARCH=arm64 SUM=$SHA256_DARWIN_ARM64 KIND='a Mac with Apple silicon' ;;
  *) fail "Pompom is built for x86-64 and 64-bit ARM processors, not $machine." ;;
esac
# A release may go out without its Intel Mac build (best effort): said here, not as a failed fetch.
[ "$SUM" != not-built ] || fail "this release has no build for ${KIND:-this processor}. Nothing was changed."

if [ $OS = darwin ]; then
  major=${MACOS%%.*}
  case $MACOS in
    *.*) minor=${MACOS#*.} minor=${minor%%.*} ;;
    *) minor=0 ;;
  esac
  case $major$minor in '' | *[!0-9]*) fail "could not tell which version of macOS this is." ;; esac
  [ "$major" -gt 13 ] || { [ "$major" -eq 13 ] && [ "$minor" -ge 5 ]; } ||
    fail "Pompom needs macOS 13.5 (Ventura) or later; this Mac has $MACOS."
fi

# Node, and so Pompom, runs on glibc 2.28 or later; systems built on musl (Alpine) are not served.
if [ $OS = darwin ]; then
  :
elif ldd --version 2>&1 | grep -qi musl || [ -n "$(ls /lib/ld-musl-* 2>/dev/null || true)" ]; then
  fail "this system uses musl (as Alpine does); Pompom's Linux build needs glibc."
fi
glibc=
[ $OS = darwin ] || glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | sed -n 's/^glibc \([0-9]*\)\.\([0-9]*\).*/\1 \2/p')
if [ -n "$glibc" ]; then
  major=${glibc% *} minor=${glibc#* }
  [ "$major" -gt 2 ] || { [ "$major" -eq 2 ] && [ "$minor" -ge 28 ]; } ||
    fail "Pompom needs glibc 2.28 or later; this system has $major.$minor."
fi

for tool in tar gzip mktemp; do
  command -v $tool >/dev/null 2>&1 || fail "it needs $tool, which is not installed."
done
if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  fail "it needs sha256sum to check what it downloads."
fi

NAME=pompom-$VERSION-$OS-$ARCH
ARCHIVE=$NAME.tar.gz

# 1. Before anything is fetched: only you can change Pompom's folders and every folder above them.
# Pompom keeps recent versions of your notes in its folder, its login service in systemd's folder
# for you and its command in ~/.local/bin; another account that could rename a folder above any of
# them could swap what this script checks for something else after the check. Ubuntu's umask of
# 002 leaves ~/.local, ~/.local/share and ~/.config open to your group; that group is yours alone
# there, so they are left as they are, as Pompom itself does (11 November 2026). Closing a folder
# is offered only when others could change it.
me=$(id -u)
# Whether the group $1 is yours alone, and folder $2 has no access list, as Pompom's own start-up
# check judges it (own-group.ts in its core): refused whenever that cannot be known for sure.
# Linux only, outside a container; users and groups from the system's files and systemd alone (no
# directory service, no systemd user records or services beyond its own plain three); your
# primary group, you named once, listed once with no member but you, no other account's primary
# group, and held by no process of another account; and the folder on a file system that lists
# access lists, with none (its group bits would then be only the list's mask).
# A path's file system type in hex, its last eight digits (a 32-bit stat may print it signed).
fs_type() {
  own_t=$(if [ -n "$FS_TYPE_PROGRAM" ]; then "$FS_TYPE_PROGRAM" "$1"; else stat -f -c %t -- "$1"; fi) || return 1
  [ -n "$own_t" ] || return 1
  while [ ${#own_t} -gt 8 ]; do own_t=${own_t#?}; done
  printf '%s\n' "$own_t"
}
# What does not depend on the folder is looked at once per run, and kept (folders are walked
# several times, and the processes cost one read each).
OWN_GROUP_SEEN='' OWN_GROUP_ALONE=''
own_group() {
  [ "$OS" = linux ] || return 1
  [ "$1" = "$(id -g)" ] || return 1
  if [ "$OWN_GROUP_SEEN" != "$1" ]; then
    OWN_GROUP_SEEN=$1 OWN_GROUP_ALONE=''
    own_rc=0
    own_group_alone "$1" || own_rc=$?
    case $own_rc in
      0) OWN_GROUP_ALONE=yes ;;
      2) OWN_GROUP_ALONE=busy ;;
    esac
  fi
  [ "$OWN_GROUP_ALONE" = yes ] || [ "$OWN_GROUP_ALONE" = busy ] || return 1
  # The folder's file system lists every access list it has as a system. attribute.
  case $(fs_type "$2") in
    ef53 | 9123683e | 58465342 | 01021994 | 1021994 | f2f52010 | 2fc12fc1) ;;
    *) return 1 ;;
  esac
  own_attrs=$("$PYTHON" -I -S -c "import os,sys;print(sum(1 for a in os.listxattr(sys.argv[1],follow_symlinks=False) if a.startswith('system.')))" "$2" 2>/dev/null) || return 1
  [ "$own_attrs" = 0 ] || return 1
  # Everything else would pass, but who holds the group could not be told: 2, not "shared".
  [ "$OWN_GROUP_ALONE" = yes ] || return 2
}
own_group_alone() {
  [ -r "$NSSWITCH" ] && [ -r "$PASSWD" ] && [ -r "$GROUP" ] || return 1
  # A container's account files say nothing of the host accounts that may share its folders.
  for own_m in $CONTAINER_MARKS; do [ ! -e "$own_m" ] || return 1; done
  [ "$(tr -s ' \t' '  ' < "$PROC/self/uid_map" 2>/dev/null | sed 's/^ //; s/ $//')" = "0 0 4294967295" ] || return 1
  own_root=$(fs_type /) || return 1
  [ "$own_root" != 794c7630 ] || return 1
  # A vertical tab, form feed or carriage return is space to the C library, not to awk: refused.
  ! LC_ALL=C grep -q "$(printf '[\013\014\015]')" "$NSSWITCH" || return 1
  awk '
    { sub(/#.*/, "") }
    # The C library reads a name up to a colon or a space, in any case: these must be plain.
    { w = $0; sub(/^[ \t]*/, "", w); sub(/[ \t:].*/, "", w); w = tolower(w) }
    (w == "passwd" || w == "group" || w == "initgroups") && $0 !~ /^[ \t]*(passwd|group|initgroups)[ \t]*:/ { bad = 1 }
    /^[ \t]*(passwd|group|initgroups)[ \t]*:/ {
      db = $0; sub(/^[ \t]*/, "", db); sub(/[ \t]*:.*/, "", db)
      if (db in said) bad = 1
      said[db] = 1
      rest = $0; sub(/^[^:]*:/, "", rest); gsub(/\[[^]]*\]/, " ", rest)
      n = split(rest, s, /[ \t]+/); c = 0
      for (i = 1; i <= n; i++) if (s[i] != "") { c++; if (s[i] != "files" && s[i] != "systemd") bad = 1 }
      if (c == 0) bad = 1
    }
    END { exit (bad || !("passwd" in said) || !("group" in said)) }' "$NSSWITCH" || return 1
  for own_d in $USERDB; do
    if [ -e "$own_d" ] || [ -L "$own_d" ]; then
      [ -d "$own_d" ] && [ -r "$own_d" ] && [ -x "$own_d" ] || return 1
      own_l=$(ls -A -- "$own_d") || return 1
      [ -z "$own_l" ] || return 1
    fi
  done
  if [ -e "$USERDB_SERVICES" ] || [ -L "$USERDB_SERVICES" ]; then
    [ -d "$USERDB_SERVICES" ] && [ -r "$USERDB_SERVICES" ] && [ -x "$USERDB_SERVICES" ] || return 1
    own_l=$(ls -A -- "$USERDB_SERVICES") || return 1
    [ -z "$(printf '%s\n' "$own_l" | grep -vxE '(io\.systemd\.(DynamicUser|Multiplexer|NameServiceSwitch))?')" ] || return 1
  fi
  own_name=$(awk -F: -v u="$me" -v g="$1" '
    /^[ \t]*$/ { next }
    /^[+-]/ || NF < 7 || $3 !~ /^[0-9]+$/ || $4 !~ /^[0-9]+$/ || length($3) > 10 || length($4) > 10 || $3 + 0 >= 4294967296 || $4 + 0 >= 4294967296 { bad = 1; next }
    { names[$1]++ }
    $3 + 0 == u + 0 { if (seen || $4 + 0 != g + 0) bad = 1; seen = 1; name = $1 }
    $4 + 0 == g + 0 { n++ }
    END { if (!bad && seen && name != "" && n == 1 && names[name] == 1) print name }' "$PASSWD")
  [ -n "$own_name" ] || return 1
  OWN_NAME=$own_name awk -F: -v g="$1" '
    BEGIN { me = ENVIRON["OWN_NAME"] }
    /^[ \t]*$/ { next }
    /^[+-]/ || NF < 4 || $3 !~ /^[0-9]+$/ || length($3) > 10 || $3 + 0 >= 4294967296 { bad = 1; next }
    $3 + 0 == g + 0 {
      n++; k = split($4, m, ",")
      for (i = 1; i <= k; i++) { x = m[i]; gsub(/^[ \t]+|[ \t]+$/, "", x); if (x != "" && x != me) bad = 1 }
    }
    END { exit (bad || n != 1) }' "$GROUP" || return 1
  # No process of another account (but root) holds the group now: a member taken out of the files
  # keeps it in what they already run. Hidden processes (hidepid) cannot be checked.
  awk '{ i = index($0, " - "); if (i == 0) next; split(substr($0, i + 3), f, " ") }
    f[1] == "proc" && (f[3] ~ /(^|,)hidepid=([^0o]|o[^f]|of[^f])/ || f[3] ~ /(^|,)subset=/) { bad = 1 }
    END { exit bad }' "$PROC/self/mountinfo" || return 1
  # A computer starting new programs all the time (a large build, say) may keep the listing below
  # from settling: looked at again after a pause, three times in all, then said to be too busy
  # (2), which is not the same as a group shared with others (1).
  own_try=1
  while :; do
    own_rc=0
    own_none_holds "$1" || own_rc=$?
    [ "$own_rc" -eq 2 ] || return "$own_rc"
    [ "$own_try" -lt 3 ] || return 2
    [ "$own_try" -gt 1 ] || say "New programs keep starting on this computer; looking again in a moment."
    own_try=$((own_try + 1))
    # No pause, no fair second look: said as busy rather than looked at again at once.
    sleep 1 || return 2
  done
}
# 0: no process of another account holds the group $1; 1: one does, or one could not be read;
# 2: new processes kept appearing, so the listing never settled.
own_none_holds() {
  # Listed again until a listing shows nothing not yet read: a holder that forks and ends while
  # being looked at leaves its child, which the next listing shows. Not settled in 8 rounds: 2.
  own_seen=' ' own_round=0
  while :; do
    own_new='' own_any=''
    # Listed by the shell itself, with no process of its own that the next listing would show as new.
    for own_f in "$PROC"/[0-9]*; do
      own_p=${own_f##*/}
      case $own_p in '' | *[!0-9]*) continue ;; esac
      own_any=1
      case $own_seen in *" $own_p "*) continue ;; esac
      own_new="$own_new $own_p"
      own_seen="$own_seen$own_p "
    done
    # No process at all, not even this one, on any round: /proc could not be listed.
    [ -n "$own_any" ] || return 1
    [ -n "$own_new" ] || break
    [ "$own_round" -lt 8 ] || return 2
    own_round=$((own_round + 1))
    own_procs=$(for own_p in $own_new; do
      cat -- "$PROC/$own_p/status" 2>/dev/null || { [ ! -e "$PROC/$own_p" ] || echo UNREADABLE; }
      echo ENDOFSTATUS
    done)
    # Not counted: one whose every user id is yours or root's (yours, sudo, and the login manager's
    # worker, which holds your groups as root). Counted: another account's, its setuid program
    # you ran included.
    printf '%s\n' "$own_procs" | awk -v u="$me" -v g="$1" '
      $1 == "UNREADABLE" { bad = 1 }
      $1 == "Uid:" { nu = NF - 1; mine = 1; for (i = 2; i <= NF; i++) if ($i + 0 != u + 0 && $i + 0 != 0) mine = 0 }
      $1 == "Gid:" { hg = 1; for (i = 2; i <= NF; i++) if ($i + 0 == g + 0) h = 1 }
      $1 == "Groups:" { hgr = 1; for (i = 2; i <= NF; i++) if ($i + 0 == g + 0) h = 1 }
      $1 == "ENDOFSTATUS" { if (seen_any && (nu != 4 || !hg || !hgr)) bad = 1; else if (seen_any && !mine && h) bad = 1; nu = 0; mine = 0; hg = 0; hgr = 0; h = 0; seen_any = 0; next }
      { seen_any = 1 }
      END { exit bad }' || return 1
  done
}
OPEN='' BUSY='' STUCK=''
# Each folder from $1 up to /, as Pompom's own start-up check walks them: each must be yours or
# the system's, and one its group or others can change must have the sticky bit (as /tmp has).
check_above() {
  at=$1
  while :; do
    if [ -e "$at" ] || [ -L "$at" ]; then
      line=$(ls -ldn -- "$at" 2>/dev/null) || {
        STUCK="$at could not be looked at."
        return
      }
      mode=${line%% *}
      uid=$(printf '%s\n' "$line" | awk '{ print $3 }')
      if [ "$uid" != "$me" ] && [ "$uid" != 0 ]; then
        STUCK="$at belongs to another account, which can change what is in it."
        return
      fi
      # On a Mac an access list can let another account change a folder whatever its mode says
      # (Codex). Entries that only deny, as a home folder's "everyone deny delete", are fine.
      # Every folder is asked: ls marks a list with + only when the folder has no extended
      # attributes, which it shows as @ instead.
      case $OS in
        darwin)
          acl=$(ls -lde -- "$at" 2>/dev/null) || {
            STUCK="$at could not be looked at."
            return
          }
          if printf '%s\n' "$acl" | sed 1d | grep ' allow ' |
            grep -Eq 'write|append|delete|add_file|add_subdirectory|chown|security'; then
            if [ "$uid" = 0 ]; then
              STUCK="its access list lets others change $at, which belongs to the system; ask whoever looks after this Mac to remove it."
            else
              STUCK="its access list lets others change $at. If only you should, remove the list with: chmod -N $(quote "$at")"
            fi
            return
          fi
          ;;
      esac
      shared=''
      case $mode in
        l* | ?????????[tT]*) ;;
        # Its group's write alone: fine when that group is yours alone.
        ?????w??[!w]*)
          own_rc=0
          own_group "$(printf '%s\n' "$line" | awk '{ print $4 }')" "$at" || own_rc=$?
          if [ "$own_rc" -eq 2 ]; then
            # Its group can change it, and who else holds that group could not be told.
            q=$(quote "$at")
            case " $BUSY " in *" $q "*) ;; *) BUSY="$q${BUSY:+ }$BUSY" ;; esac
          elif [ "$own_rc" -ne 0 ]; then
            shared=yes
          fi
          ;;
        ?????w* | ????????w*) shared=yes ;;
      esac
      if [ -n "$shared" ]; then
        if [ "$uid" = 0 ]; then
          STUCK="others can change $at, which belongs to the system; ask whoever looks after this computer to close it."
          return
        fi
        q=$(quote "$at")
        case " $OPEN " in *" $q "*) ;; *) OPEN="$q${OPEN:+ }$OPEN" ;; esac
      fi
    fi
    [ "$at" != / ] || return 0
    at=$(dirname -- "$at")
  done
}
# A path resolved one folder at a time from /, into REAL: every link met on the way (a
# ~/.local/share kept elsewhere, say, or a link to a link) is followed, and the folders above each
# link are walked too, since whoever can change a link's folder can change where it leads. Parts
# not made yet are kept as written. Each prefix built is already a real path, so the walk above
# REAL covers every folder the path passes through.
resolve_checked() {
  todo=$1 REAL='' hops=0
  while :; do
    while :; do
      case $todo in
        /*) todo=${todo#/} ;;
        *) break ;;
      esac
    done
    [ -n "$todo" ] || break
    case $todo in
      */*) part=${todo%%/*} todo=${todo#*/} ;;
      *) part=$todo todo='' ;;
    esac
    case $part in
      .) continue ;;
      ..)
        REAL=$(dirname -- "${REAL:-/}")
        [ "$REAL" != / ] || REAL=''
        continue
        ;;
    esac
    next=$REAL/$part
    if [ -L "$next" ]; then
      hops=$((hops + 1))
      if [ $hops -gt 40 ]; then
        STUCK="$1 leads through too many links."
        return
      fi
      check_above "$next"
      [ -z "$STUCK" ] || return 0
      target=$(readlink -- "$next") || {
        STUCK="$next could not be looked at."
        return
      }
      case $target in /*) REAL='' ;; esac
      todo=$target${todo:+/$todo}
    else
      REAL=$next
    fi
  done
  REAL=${REAL:-/}
}
check_folders() {
  OPEN='' BUSY='' STUCK=''
  # Users and groups looked at afresh for each walk: they could change while a question waits.
  OWN_GROUP_SEEN='' OWN_GROUP_ALONE=''
  for f in "$DATA" "$UNITS" "$BIN_DIR"; do
    resolve_checked "$f"
    if [ -n "$STUCK" ]; then return; fi
    check_above "$REAL"
    if [ -n "$STUCK" ]; then return; fi
  done
}

[ ! -L "$DATA" ] || fail "$DATA is a link; Pompom keeps its records only in a folder of its own. Nothing was changed."
check_folders
[ -z "$STUCK" ] || fail "$STUCK Nothing was changed."
BUSY_WHY="new programs kept starting on this computer while the script looked at who else uses your group, so it could not tell whether anyone else can change"
if [ -n "$OPEN$BUSY" ]; then
  [ -z "$OPEN" ] || say "Others in your group can change these folders, so Pompom will not keep its records, its login service or its command under them: $OPEN"
  [ -z "$BUSY" ] || say "Your group can change these folders, and $BUSY_WHY them, so Pompom will not keep its records, its login service or its command under them as they are: $BUSY"
  CLOSE="$OPEN${OPEN:+${BUSY:+ }}$BUSY"
  if ask "Close them to others (chmod go-w $CLOSE)?"; then
    eval "chmod go-w $CLOSE" || fail "could not close $CLOSE. Nothing else was changed."
    say "Closed."
  elif [ -n "$OPEN" ]; then
    fail "others in your group can change folders above Pompom's. Nothing was changed. If only you should change them, run this, then this script again:
  chmod go-w $CLOSE"
  else
    fail "$BUSY_WHY folders above Pompom's. Nothing was changed. Run this script again in a moment, or, if only you should change them, run this, then this script again:
  chmod go-w $CLOSE"
  fi
fi

mkdir -p "$DATA" "$BIN_DIR"
chmod 700 "$DATA"
check_folders
[ -z "$STUCK$OPEN" ] || fail "a folder above Pompom's is still open to others (${STUCK:-$OPEN}). Nothing was installed."
[ -z "$BUSY" ] || fail "$BUSY_WHY $BUSY. Nothing was installed. Run this script again in a moment."

# The current link and the versions folder are this script's own; anything else in their place
# (a folder, a file, a link elsewhere) was not made by it, and is not replaced or written into.
if [ -L "$DATA/current" ]; then
  case $(readlink "$DATA/current") in
    versions/*/* | versions/ | versions/. | versions/..) fail "$DATA/current is not a link this script made. Move it away, then run this script again. Nothing was changed." ;;
    versions/*) ;;
    *) fail "$DATA/current is not a link this script made. Move it away, then run this script again. Nothing was changed." ;;
  esac
elif [ -e "$DATA/current" ]; then
  fail "$DATA/current is a folder or a file, not a link this script made. Move it away, then run this script again. Nothing was changed."
fi
if [ -L "$DATA/versions" ] || { [ -e "$DATA/versions" ] && [ ! -d "$DATA/versions" ]; }; then
  fail "$DATA/versions is not a folder this script made. Move it away, then run this script again. Nothing was changed."
fi

# Only one install at a time, working in a fresh folder of its own inside Pompom's (now private)
# folder.
LOCK=$DATA/.install-lock
# Whether a process has gone: only "no such process" says so. kill -0 also fails for another
# person's process, which ps still lists (2.8 b); with no ps that works, kill -0 decides, as before.
process_gone() {
  kill -0 "$1" 2>/dev/null && return 1
  gone_pids=$(ps -Ao pid= 2>/dev/null) || return 0
  for gone_pid in $gone_pids; do [ "$gone_pid" = "$1" ] && return 1; done
  return 0
}
# This start of the computer, as Pompom's updater reads it too: Linux's boot_id, macOS's boot session.
# Empty when it cannot be read. Every lock-taker writes it beside its number (2.8 b).
BOOT_ID=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || sysctl -n kern.bootsessionuuid 2>/dev/null) || BOOT_ID=
case $BOOT_ID in '' | *[!0-9A-Za-z-]*) BOOT_ID= ;; esac
# Whether a lock was made in an earlier start of this computer: whatever process number it names
# is gone, or now another's. Told by the start's identity, never by clocks, which can be put right
# while a lock is held. A lock with none (an older Pompom's) goes by its number and age.
made_before_start() {
  [ -n "$BOOT_ID" ] || return 1
  lock_boot=$(cat "$1/boot" 2>/dev/null) || return 1
  case $lock_boot in '' | *[!0-9A-Za-z-]*) return 1 ;; esac
  [ "$lock_boot" != "$BOOT_ID" ]
}
# Whether a lock was left by a process that has gone. Only a positive whole number names an owner;
# a lock naming none goes by its age, as no install takes half an hour.
lock_is_dead() {
  made_before_start "$1" && return 0
  lock_owner=$(cat "$1/pid" 2>/dev/null) || lock_owner=
  case $lock_owner in
    '' | 0* | *[!0-9]*) [ -n "$(find "$1" -maxdepth 0 -mmin +30 2>/dev/null)" ] ;;
    *) process_gone "$lock_owner" ;;
  esac
}
# A guard names its taker in a file of its own name, owner-<pid>. One whose taker has gone loses that
# file, then the folder only while it is empty, so a guard made again in its place (holding its own
# taker's file) is never touched; one naming a live taker is left; one naming no one (a crash between
# making it and naming the taker) goes after two minutes (10 November 2026, option b).
clear_dead_guard() {
  [ -d "$1" ] || return 0
  guard_names=$(ls -A "$1" 2>/dev/null) || return 0
  if [ -z "$guard_names" ]; then
    if [ -n "$(find "$1" -maxdepth 0 -mmin +2 2>/dev/null)" ]; then rmdir "$1" 2>/dev/null || true; fi
    return 0
  fi
  case $guard_names in
    *"
"*) return 0 ;;
    owner-[1-9]*) guard_pid=${guard_names#owner-} ;;
    *) return 0 ;;
  esac
  case $guard_pid in *[!0-9]*) return 0 ;; esac
  [ ${#guard_pid} -le 9 ] || return 0
  process_gone "$guard_pid" || return 0
  rm "$1/owner-$guard_pid" 2>/dev/null || return 0
  rmdir "$1" 2>/dev/null || true
}
# Take a dead lock away, one at a time (a folder beside the lock, naming its taker), checking under
# that guard that it is still the dead lock that was seen, so a live lock made in its place is never
# touched.
take_away_dead_lock() {
  lock_seen=$(cat "$LOCK/pid" 2>/dev/null) || lock_seen=
  lock_is_dead "$LOCK" || return 1
  lock_guard=$LOCK-taking
  clear_dead_guard "$lock_guard"
  mkdir "$lock_guard" 2>/dev/null || return 1
  lock_gone=1
  if : >"$lock_guard/owner-$$" 2>/dev/null; then
    lock_now=$(cat "$LOCK/pid" 2>/dev/null) || lock_now=
    if [ "$lock_now" = "$lock_seen" ] && lock_is_dead "$LOCK"; then
      rm -rf "$LOCK"
      lock_gone=0
    fi
  fi
  rm -f "$lock_guard/owner-$$"
  rmdir "$lock_guard" 2>/dev/null || true
  return $lock_gone
}
# The process number goes in the lock, so a long download is not mistaken for an abandoned install.
make_lock() {
  mkdir "$LOCK" 2>/dev/null || return 1
  if printf '%s' "$$" >"$LOCK/pid" 2>/dev/null; then
    [ -z "$BOOT_ID" ] || printf '%s' "$BOOT_ID" >"$LOCK/boot" 2>/dev/null || true
    return 0
  fi
  rm -rf "$LOCK"
  fail "could not write in $DATA. Is the disk full?"
}
release_lock() {
  [ "$(cat "$LOCK/pid" 2>/dev/null)" = "$$" ] && rm -rf "$LOCK"
  return 0
}
if ! make_lock; then
  take_away_dead_lock && make_lock ||
    fail "another install or update of Pompom is running. Wait for it to finish, then try again."
fi
# Never back to an older version unasked (security review, area 6): an old installer, genuine and
# signed, run again would otherwise put its older Pompom over a newer one. Judged before anything is
# fetched, so no downloaded code runs first. Versions not named as releases are not compared.
installed_version() {
  [ -L "$DATA/current" ] || return 0
  v=$(readlink "$DATA/current")
  printf '%s' "${v#versions/}"
}
# Whether release $1 comes before release $2: numbers as numbers, a pre-release before its release,
# as Pompom's own updater orders them (packages/core/src/update/release.ts, compareVersions).
version_before() {
  awk -v a="$1" -v b="$2" '
    function num(x) { return x ~ /^[0-9]+$/ }
    BEGIN {
      na = split(a, A, "-"); nb = split(b, B, "-")
      split(A[1], x, "."); split(B[1], y, ".")
      for (i = 1; i <= 3; i++) if (x[i] + 0 != y[i] + 0) exit !(x[i] + 0 < y[i] + 0)
      pa = substr(a, length(A[1]) + 2); pb = substr(b, length(B[1]) + 2)
      if (na < 2 && nb < 2) exit 1
      if (na < 2) exit 1
      if (nb < 2) exit 0
      n = split(pa, P, "."); m = split(pb, Q, ".")
      for (i = 1; i <= (n > m ? n : m); i++) {
        if (i > n) exit 0
        if (i > m) exit 1
        if (num(P[i]) && num(Q[i])) { if (P[i] + 0 != Q[i] + 0) exit !(P[i] + 0 < Q[i] + 0) }
        else if (num(P[i]) != num(Q[i])) exit !num(P[i])
        else if (("" P[i]) != ("" Q[i])) exit !(("" P[i]) < ("" Q[i]))
      }
      exit 1
    }'
}
RELEASE_NAME='^[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*(-[0-9A-Za-z][0-9A-Za-z]*(\.[0-9A-Za-z][0-9A-Za-z]*)*)?$'
HAVE=$(installed_version)
if [ -n "$HAVE" ] && [ $ROLLBACK = no ] &&
  printf '%s\n' "$HAVE" | grep -Eq "$RELEASE_NAME" && printf '%s\n' "$VERSION" | grep -Eq "$RELEASE_NAME" &&
  version_before "$VERSION" "$HAVE"; then
  release_lock
  fail "Pompom $HAVE is installed, newer than this installer's $VERSION. Nothing was changed. To go back to $VERSION on purpose, run this installer again with --rollback. If you pasted one line ending in | sh, end it with | sh -s -- --rollback instead."
fi

WORK=$(mktemp -d "$DATA/.install.XXXXXX") || fail "could not make a folder to work in."
# The same version installed again: its old copy is moved out of the way before the new one takes its
# place. Stopped between the two, the old copy goes back, so Pompom is never left with neither.
REPLACED=
put_back() {
  [ -n "$REPLACED" ] || return 0
  # A version folder that was a link may lead nowhere from where it was moved to: it is there all the same.
  [ -d "$REPLACED" ] || [ -L "$REPLACED" ] || return 0
  if [ -e "$DATA/versions/$VERSION" ] || [ -L "$DATA/versions/$VERSION" ]; then return 0; fi
  mv "$REPLACED" "$DATA/versions/$VERSION" || return 1
  # The folder made to keep a copy with notes in, empty again; the work folder goes below.
  rmdir "$(dirname "$REPLACED")" 2>/dev/null || :
}
# An old copy that cannot go back is kept where it is, never removed with the work folder.
trap 'if put_back; then rm -rf "$WORK"; else say "Your copy of Pompom is in $REPLACED. Run this installer again to finish."; fi; release_lock' EXIT
trap 'exit 130' INT TERM HUP

# 2. Fetch.
fetch() {
  if [ -n "$FROM" ]; then
    [ -f "$FROM/$1" ] || fail "there is no $1 in $FROM."
    cp "$FROM/$1" "$2" || fail "could not copy $1 from $FROM."
    return
  fi
  if [ -n "$TEST_SOURCE" ]; then
    test_fetch "$1" "$2"
    return
  fi
  if [ -n "$SOURCE" ]; then
    url=$SOURCE/$1
    case $url in
      https://*) ;;
      *) fail "Pompom is fetched only over HTTPS, not from $url." ;;
    esac
  else
    url=https://github.com/$REPO/releases/download/v$VERSION/$1
    case $url in
      https://github.com/*) ;;
      *) fail "Pompom is fetched only from GitHub over HTTPS, not from $url." ;;
    esac
  fi
  if command -v curl >/dev/null 2>&1; then
    curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL -o "$2" "$url" ||
      fail "could not fetch $url."
  elif command -v wget >/dev/null 2>&1; then
    wget --https-only --secure-protocol=TLSv1_2 -q -O "$2" "$url" || fail "could not fetch $url."
  else
    fail "it needs curl or wget to fetch Pompom."
  fi
}

if [ -n "$FROM" ]; then
  say "Copying Pompom $VERSION for ${KIND:-$ARCH} from $FROM..."
else
  say "Fetching Pompom $VERSION for ${KIND:-$ARCH}..."
fi
fetch "$ARCHIVE" "$WORK/$ARCHIVE"

# 3. Check: the checksum written into this script for this release, then the attestation.
got=$(sha256 "$WORK/$ARCHIVE")
[ "$got" = "$SUM" ] ||
  fail "the archive is not the one this script was made for (its SHA-256 is $got, not $SUM). Nothing was changed."
if [ -n "$FROM" ]; then
  say "Checked that the copy is complete and unchanged."
elif [ -n "$TEST_SOURCE" ]; then
  say "Test source: the build attestation is not checked."
elif [ -n "$SOURCE" ]; then
  say "Checked that it arrived complete and unchanged."
elif ! command -v gh >/dev/null 2>&1; then
  say "Checked its SHA-256. (With GitHub's gh installed, its build attestation is checked too.)"
# github.com's own sign-in alone: gh auth status also fails for an expired second account or another
# host, and that must never turn the check off.
elif ! gh auth token --hostname github.com >/dev/null 2>&1; then
  # A gh from before `auth token` (2.17) fails that too, signed in or not: its `auth status` tells.
  ! gh auth status --hostname github.com >/dev/null 2>&1 ||
    fail "this gh is too old to check GitHub's build attestation. Nothing was changed. Update gh to 2.49 or later, then run this again."
  say "Checked its SHA-256. (gh is not signed in to github.com, so its build attestation was not checked.)"
else
  GH_HOST=github.com gh attestation verify "$WORK/$ARCHIVE" --repo "$REPO" \
    --signer-workflow "$REPO/.github/workflows/release.yml" >/dev/null 2>&1 ||
    fail "gh could not confirm GitHub's build attestation for this archive. Nothing was changed. If gh is older than 2.49, update it. If its sign-in to github.com has expired, sign in again, then run this again:
  gh auth login"
  say "Checked its SHA-256 and GitHub's build attestation."
fi

# 4. Every entry a plain file or folder inside the one folder, before anything is unpacked.
tar -tzf "$WORK/$ARCHIVE" >"$WORK/names" 2>/dev/null ||
  fail "the archive is incomplete or damaged. Nothing was changed."
tar -tvzf "$WORK/$ARCHIVE" >"$WORK/long" 2>/dev/null ||
  fail "the archive is incomplete or damaged. Nothing was changed."
[ "$(wc -l <"$WORK/names")" -eq "$(wc -l <"$WORK/long")" ] ||
  fail "the archive holds a name that cannot be read safely. Nothing was changed."
while IFS= read -r entry; do
  case $entry in
    "$NAME" | "$NAME/" | "$NAME"/*) ;;
    *) fail "the archive holds an entry outside its folder ($entry). Nothing was changed." ;;
  esac
  case /$entry/ in
    */../* | */./*) fail "the archive holds an entry that leads out of its folder ($entry). Nothing was changed." ;;
  esac
done <"$WORK/names"
while IFS= read -r line; do
  case $line in
    -* | d*) ;;
    *) fail "the archive holds a link or a special file (${line##* }). Nothing was changed." ;;
  esac
done <"$WORK/long"

# 5. Unpack beside the versions, check, then move into place.
mkdir "$WORK/unpacked"
tar -xzf "$WORK/$ARCHIVE" -C "$WORK/unpacked" 2>/dev/null ||
  fail "the archive could not be unpacked. Nothing was changed."
[ "$(ls -A "$WORK/unpacked")" = "$NAME" ] ||
  fail "the archive did not hold one folder named $NAME. Nothing was changed."
[ -z "$(find "$WORK/unpacked" ! -type f ! -type d)" ] ||
  fail "the archive held a link or a special file. Nothing was changed."
NEW=$WORK/unpacked/$NAME
# A folder copied over AirDrop or downloaded by a browser is marked as from the internet, and macOS
# would then refuse to run Pompom's Node until each part was approved by hand. The archive has been
# checked against this script's SHA-256, so the mark is taken off Pompom's own files (only).
if [ $OS = darwin ] && command -v xattr >/dev/null 2>&1; then
  xattr -dr com.apple.quarantine "$NEW" 2>/dev/null || :
fi
[ "$(cat "$NEW/VERSION" 2>/dev/null)" = "$VERSION" ] ||
  fail "the archive is not Pompom $VERSION. Nothing was changed."
"$NEW/bin/pompom" --help >/dev/null 2>&1 ||
  fail "Pompom $VERSION does not run on this computer. Nothing was changed."

mkdir -p "$DATA/versions"
was=
if [ -L "$DATA/current" ]; then
  was=$(readlink "$DATA/current")
  was=${was#versions/}
fi
VAULT=$(registered_vault)
if [ -e "$DATA/versions/$VERSION" ] || [ -L "$DATA/versions/$VERSION" ]; then
  # The same version again: the fresh copy replaces it. Should the old copy hold notes (a notebook
  # made inside it, say), it is moved aside in Pompom's folder and kept, never removed.
  if [ ! -L "$DATA/versions/$VERSION" ] && holds_notes "$DATA/versions/$VERSION"; then
    aside=$(mktemp -d "$DATA/kept-$VERSION.XXXXXX") || fail "could not make a folder to keep $DATA/versions/$VERSION in. Nothing was changed."
    REPLACED=$aside/$VERSION
    mv "$DATA/versions/$VERSION" "$REPLACED"
    KEPT="$KEPT${KEPT:+ }$(quote "$aside/$VERSION")"
  else
    REPLACED=$WORK/replaced
    mv "$DATA/versions/$VERSION" "$REPLACED"
  fi
fi
mv "$NEW" "$DATA/versions/$VERSION"

# The current link moves in one step, so it always leads to a whole version (GNU mv -T renames
# over the old link, never into what it leads to). A Mac's mv has no -T, so the new version's own
# Node renames it (rename(2) replaces the link in one step). Only if both fail is the old link
# (checked above to be this script's) removed first, and the new one renamed into its place.
ln -s "versions/$VERSION" "$WORK/current"
if ! mv -T "$WORK/current" "$DATA/current" 2>/dev/null &&
  ! "$DATA/versions/$VERSION/libexec/node" -e 'require("fs").renameSync(process.argv[1], process.argv[2])' \
    "$WORK/current" "$DATA/current" 2>/dev/null; then
  if [ -L "$DATA/current" ]; then rm -f "$DATA/current"; fi
  [ ! -e "$DATA/current" ] || fail "$DATA/current changed while installing; nothing was moved there."
  mv "$WORK/current" "$DATA/current"
fi
if [ ! -L "$DATA/current" ] || [ "$(readlink "$DATA/current")" != "versions/$VERSION" ]; then
  fail "the current link could not be moved to $VERSION."
fi
# The version installed by hand is not on trial: an earlier trial's counts would otherwise send it
# back to the version before (docs/update-resilience-plan.md, 2.1). The trial's file goes first.
rm -f "$DATA/update-trial"
rm -f "$DATA"/update-count-$TRIAL_ID-local.pompom.$SERVICE_ID "$DATA"/update-count-$TRIAL_ID-pompom-$SERVICE_ID "$DATA"/update-back-$TRIAL_ID "$DATA"/update-proven-$TRIAL_ID

# The version before is kept (Pompom may still be running it until it moves to this one). Older
# ones go, unless they hold notes (as a notebook an earlier install let be made there would).
for old in "$DATA/versions"/*; do
  [ -e "$old" ] || [ -L "$old" ] || continue
  v=$(basename "$old")
  # A version a Pompom process still runs is kept, whatever its age (Codex). With no process list
  # to look at (no ps here, or one that cannot list commands), every older version is kept: one
  # may be running.
  procs=$(ps -Ao command 2>/dev/null) || continue
  if printf '%s\n' "$procs" |
    awk -v p="$old/lib/main.js" 'index($0, p) && $1 !~ /(^|\/)awk$/ { f = 1 } END { exit !f }'; then
    continue
  fi
  [ "$v" = "$VERSION" ] || [ "$v" = "$was" ] || remove_part "$old"
done

# A version an earlier install set aside as holding notes only because of its packages' READMEs
# (kept-<version>.<random>, holding that one version and nothing else, the Air, 23 November 2026)
# goes now, unless it holds notes by today's rule or a Pompom process still runs from it.
for aside in "$DATA"/kept-*.*; do
  [ -d "$aside" ] && [ ! -L "$aside" ] || continue
  inner=$(ls -A "$aside" 2>/dev/null) || continue
  case $inner in '' | *'
'*) continue ;; esac
  [ -d "$aside/$inner" ] && [ ! -L "$aside/$inner" ] || continue
  procs=$(ps -Ao command 2>/dev/null) || continue
  if printf '%s\n' "$procs" |
    awk -v p="$aside/$inner/lib/main.js" 'index($0, p) && $1 !~ /(^|\/)awk$/ { f = 1 } END { exit !f }'; then
    continue
  fi
  holds_notes "$aside/$inner" || rm -rf "$aside"
done

# 5b. Keeping up to date (docs/auto-update-plan.md). A friends' install keeps itself up to date by
# default (22 October 2026; the friends are told), from the link it came from. A choice made
# before (switched off in Settings) is kept, and a file that cannot be read is replaced. A public install
# keeps up to date from GitHub, said plainly.  Windows waits.
update_json_good() {
  [ -f "$DATA/update.json" ] || return 1
  compact=$(tr -d ' \t\r\n' <"$DATA/update.json" 2>/dev/null) || return 1
  case $compact in '{'*'}') ;; *) return 1 ;; esac
  case $compact in *'"enabled":true'* | *'"enabled":false'*) ;; *) return 1 ;; esac
  case $compact in *'"channel":"friends"'* | *'"channel":"public"'*) ;; *) return 1 ;; esac
  case $compact in *'"base":"https://'*) ;; *) return 1 ;; esac
  # Read as the updater reads it, by the version just installed. Should its Node not run at all,
  # what the shell saw stands: a choice made before is not thrown away for that.
  rc=0
  "$DATA/versions/$VERSION/libexec/node" -e 'let c;try{c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))}catch{process.exit(3)}process.exit(c&&typeof c.enabled==="boolean"&&(c.channel==="friends"||c.channel==="public")&&typeof c.base==="string"&&c.base.startsWith("https://")?0:3)' "$DATA/update.json" 2>/dev/null || rc=$?
  [ "$rc" -ne 3 ]
}
if [ -d "$DATA/update.json" ] && [ ! -L "$DATA/update.json" ]; then
  # Never removed: only a file is Pompom's own, and a folder may hold anything.
  say "Left $DATA/update.json as it is: it is a folder, where Pompom keeps its update setting in a file. Move it away and run this script again to keep Pompom up to date."
elif [ -e "$DATA/update.json" ] && ! update_json_good; then
  rm -f "$DATA/update.json"
fi
if [ -n "$SOURCE" ] && [ ! -e "$DATA/update.json" ]; then
  printf '{"enabled": true, "channel": "friends", "base": "%s"}\n' "$SOURCE" >"$DATA/update.json.tmp" &&
    chmod 600 "$DATA/update.json.tmp" && mv "$DATA/update.json.tmp" "$DATA/update.json" ||
    say "Pompom could not set itself to keep up to date; paste this line again for each new version."
elif [ -z "$SOURCE" ] && [ ! -e "$DATA/update.json" ]; then
  # A public install (27 October 2026): on by default, said plainly, with or without someone to answer.
  if printf '{"enabled": true, "channel": "public", "base": "https://github.com/%s/releases/latest/download"}\n' "$REPO" >"$DATA/update.json.tmp" &&
    chmod 600 "$DATA/update.json.tmp" && mv "$DATA/update.json.tmp" "$DATA/update.json"; then
    say "Pompom keeps itself up to date: it checks GitHub for a new version once a day and sends nothing else. Switch it off in Settings."
  else
    say "Pompom could not set itself to keep up to date; run this script again for each new version."
  fi
fi

# 6. The command. How it is typed by its whole path, for a terminal that does not find it by name.
# Words to show, for the shell that reads them to expand.
# shellcheck disable=SC2088
typed='~/.local/bin/pompom'
if [ -L "$LINK" ] && [ "$(readlink "$LINK")" = "$DATA/current/bin/pompom" ]; then
  :
elif [ -e "$LINK" ] || [ -L "$LINK" ]; then
  say "Left $LINK as it is: it is not this install's link. Run Pompom as $DATA/current/bin/pompom, or remove $LINK and run this script again."
  typed=$(quote "$DATA/current/bin/pompom")
else
  ln -s "$DATA/current/bin/pompom" "$LINK"
fi

if [ -n "$was" ] && [ "$was" != "$VERSION" ]; then
  say "Pompom is updated to $VERSION (from $was, which is kept). If it is running, it moves to $VERSION once nothing is being written."
else
  say "Pompom $VERSION is installed."
fi

if [ -n "$KEPT" ]; then
  say "Kept, because they hold notes (a notebook, markdown files or a git repository): $KEPT"
  say "Move your notes out of Pompom's folder; it is for Pompom's own program and records."
fi

case :${PATH-}: in
  *:"$BIN_DIR":* | *:"$BIN_DIR/":*) ;;
  *)
    say ""
    if [ $OS = darwin ]; then
      # A Mac's Terminal starts a login shell, which reads ~/.zprofile (zsh) or ~/.bash_profile.
      case ${SHELL-} in
        */bash) profile=$HOME/.bash_profile ;;
        *) profile=$HOME/.zprofile ;;
      esac
      # Written as it is, for the shell to expand each time it starts.
      # shellcheck disable=SC2016
      line='export PATH="$HOME/.local/bin:$PATH"'
      shown="~${profile#"$HOME"}"
      if [ -f "$profile" ] && grep -qF "$line" "$profile"; then
        say "Your Terminal settings ($shown) already find the pompom command: open a new Terminal window to use it."
      elif ask_yes "Add one line to your Terminal settings ($shown), so Terminal can find the pompom command?"; then
        printf '
# Pompom
%s
' "$line" >>"$profile" || fail "could not write to $profile."
        say "Added. The pompom command works in new Terminal windows."
      else
        say "To use the pompom command, run this, then open a new Terminal window:"
        say "  echo '$line' >> $(quote "$profile")"
      fi
    else
      say "$BIN_DIR is not on your PATH yet, so the pompom command is not found by name."
      say "Sign out and in again: Ubuntu, Fedora and most others add it then. Until then, type $typed instead."
      say "If it is still not found after that, add it, then sign out and in once more:"
      say "  echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.profile"
    fi
    ;;
esac

# On a Mac, git and the compiler that builds Pompom's login launcher and its Notifier come with
# Apple's command-line tools. Without them Pompom installs, but `pompom init` cannot start it at
# login, so the first run waits for them.
TOOLS=yes
if [ $OS = darwin ] && ! "$XCODE_SELECT" -p >/dev/null 2>&1; then
  TOOLS=no
  say ""
  say "Pompom needs Apple's command-line tools, a free part of macOS, to keep the history of your notes and to start automatically."
  if ask_yes "Install them now? A macOS window will ask you; it takes a few minutes."; then
    "$XCODE_SELECT" --install >/dev/null 2>&1 || :
    say "When they have finished, run the same install line again to set up your notebook."
  else
    say "To install them later, run: xcode-select --install"
    say "Then run the same install line again to set up your notebook."
  fi
fi

# History needs a recent git (core's MIN_GIT): say so, and how to get one, but install anyway.
git_version=
[ $TOOLS = yes ] || GIT_DIRS=''
for d in $GIT_DIRS; do
  if [ -x "$d/git" ]; then
    git_version=$("$d/git" --version 2>/dev/null | sed -n 's/^git version \([0-9]*\)\.\([0-9]*\).*/\1 \2/p')
    break
  fi
done
os_id='' os_version=''
if [ -r "$OS_RELEASE" ]; then
  os_id=$(sed -n 's/^ID="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$OS_RELEASE")
  os_version=$(sed -n 's/^VERSION_ID="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$OS_RELEASE")
fi
ppa() {
  say "On Ubuntu, git's maintainers publish a newer git. To use it, run:"
  say "  sudo add-apt-repository ppa:git-core/ppa"
  say "  sudo apt update && sudo apt install git"
}
git_ok=yes
if [ $TOOLS = no ]; then
  :
elif [ -z "$git_version" ]; then
  git_ok=no
  say ""
  say "git is not installed here. Pompom works without it, but keeps no history of your notes until it is."
  case $os_id:${os_version%%.*} in
    ubuntu:1[0-9] | ubuntu:2[0-3]) ppa ;;
    ubuntu:* | debian:*) say "To install it, run: sudo apt install git" ;;
    fedora:*) say "To install it, run: sudo dnf install git" ;;
    *) say "Install git $GIT_MIN_MAJOR.$GIT_MIN_MINOR or later from your system's packages." ;;
  esac
else
  major=${git_version% *} minor=${git_version#* }
  if [ "$major" -lt $GIT_MIN_MAJOR ] || { [ "$major" -eq $GIT_MIN_MAJOR ] && [ "$minor" -lt $GIT_MIN_MINOR ]; }; then
    git_ok=no
    say ""
    say "This system's git is $major.$minor; Pompom keeps the history of your notes with git $GIT_MIN_MAJOR.$GIT_MIN_MINOR or later. Pompom works, but keeps no long-term history until git is newer."
    case $OS:$os_id in
      darwin:*)
        # Apple's tools with a newer git (Xcode 26's, git 2.50) need macOS 15.6 or later; before
        # that Apple's git stops at 2.39, so updating the tools would not help (core's gitAdvice).
        mac_major=${MACOS%%.*} mac_minor=${MACOS#*.}
        case $MACOS in *.*) mac_minor=${mac_minor%%.*} ;; *) mac_minor=0 ;; esac
        if [ "$mac_major" -gt 15 ] || { [ "$mac_major" -eq 15 ] && [ "$mac_minor" -ge 6 ]; }; then
          say "To get a newer one, update Apple's command-line tools in System Settings, Software Update."
        else
          say "On this version of macOS, Apple's git stops at 2.39; a newer one needs macOS 15.6 or later. Until then, the History panel keeps each note's saves from the last 7 days."
          git_ok=later
        fi
        ;;
      *:ubuntu) ppa ;;
      *) say "Install git $GIT_MIN_MAJOR.$GIT_MIN_MINOR or later from your system's packages." ;;
    esac
  fi
fi
# Not where nothing can be done on this Mac yet: there is nothing to check after.
[ $git_ok != no ] || say "Then run pompom doctor to check that history is on."

# 6b. Search by meaning's file (docs/search-by-meaning-plan.md, section 4), on a first install only:
# asked once, Return is yes, before anything starts the server, which gets the file in the
# background, so the install never waits for it. The command says whether to ask and in what words;
# with nobody at the terminal nothing is asked and nothing kept, so a later install at one asks.
# An update is not asked: the command bar offers the file when it would help.
# Each call has a deadline and its answer is capped, so a pompom that hangs never holds the install
# up; a question nobody could answer (Ctrl-D, no terminal) keeps nothing (Codex, step 8).
if [ -z "$was" ] && { [ -n "$TEST_ANSWER" ] || (exec <"$TTY_PATH") 2>/dev/null; }; then
  # Only a whole answer counts: one that failed or ran out of time is no answer at all.
  offer=
  if said=$(mktemp "${TMPDIR:-/tmp}/pompom-offer.XXXXXX" 2>/dev/null); then
    if with_deadline "$MEANING_DEADLINE" "$said" "$DATA/current/bin/pompom" meaning offer --json 2>/dev/null </dev/null; then
      offer=$(head -c 65536 "$said")
    fi
    rm -f "$said"
  fi
  case $offer in
    *'"ask":true'*)
      question=$(printf '%s\n' "$offer" | sed -n 's/.*"question":"\([^"]*\)".*/\1/p')
      say ""
      ask_kept "${question:-Search by meaning: one-time download of a model file; it runs on this computer. Download it? (suggested)}"
      if [ -n "$answered" ]; then
        with_deadline "$MEANING_DEADLINE" /dev/null "$DATA/current/bin/pompom" meaning offer --answer "$answered" 2>/dev/null </dev/null &&
          [ "$answered" = yes ] && say "The download starts when Pompom first opens. Settings, under Search by meaning, shows how far it is." || :
      fi
      ;;
  esac
fi

# 7. The first run, only if asked (on an update, only with --init), and on a Mac once the
# command-line tools are there.
run_init=no
[ $TOOLS = yes ] || INIT=no
# A first install, or the same version run again with no notebook set up: the line a person is told
# to run again once Apple's command-line tools are there (above).
setup_due=no
if [ -z "$was" ] || { [ "$was" = "$VERSION" ] && [ -z "$VAULT" ]; }; then setup_due=yes; fi
case $INIT in
  yes) run_init=yes ;;
  ask) if [ $setup_due = yes ] && ask_yes "Set up your notebook now?"; then run_init=yes; fi ;;
esac
if [ $run_init = yes ]; then
  # Through the stable path, so the login service names it and not this version's folder.
  cmd=$LINK
  [ "$(readlink "$LINK" 2>/dev/null)" = "$DATA/current/bin/pompom" ] || cmd=$DATA/current/bin/pompom
  # What git this computer needs, where it was said above for this system: not a second time by
  # init. Where nothing was said, init says what it finds.
  if [ $TOOLS = no ] || [ $git_ok != yes ]; then
    POMPOM_GIT_SAID=1
    export POMPOM_GIT_SAID
  else
    unset POMPOM_GIT_SAID
  fi
  if (exec </dev/tty) 2>/dev/null; then
    "$cmd" init </dev/tty || exit $?
  else
    "$cmd" init || exit $?
  fi
elif [ $setup_due = yes ] && [ $TOOLS = yes ]; then
  say ""
  # By its whole path where this terminal does not find it by name yet, as after a first install.
  case $typed:${PATH-}: in
    "~"*:"$BIN_DIR":* | "~"*:"$BIN_DIR/":*) typed=pompom ;;
  esac
  say "To set up your notebook, run: $typed init"
fi

# 8. After an update, Pompom opens again in the browser, so pasting the line is all a new version
# takes. Only for a notebook set up here, and never fails the install: a terminal away from the
# screen is told so by pompom open itself. Not running, it is started only when it already starts
# at login for that notebook (the user chose that; pompom start would otherwise set up a login
# service they never asked for); otherwise they are told how. Every command is for that notebook,
# whatever folder the line was pasted in: run from / with no POMPOM_VAULT, so Pompom reads the
# notebook from config.json itself (its JSON whole), and bounded, so the install always ends.
# The notebook's path as config.json holds it, its common JSON escapes undone: only to find its
# login service, so a path spelled otherwise (a tab in it) is only left unstarted.
notebook=$(registered_vault | sed 's/\\"/"/g; s/\\\\/\\/g')
# The service is found by the notebook's path written as Pompom writes it there (launchd.ts's XML
# escapes, systemd.ts's unitWord), the whole word: a path spelled differently is only left unstarted.
has_login_service() {
  if [ $OS = darwin ]; then
    word="<string>$(printf '%s' "$1" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g; s/"/\&quot;/g')</string>"
    set -- "$UNITS"/local.pompom.*.plist
  else
    word="\"--vault\" \"$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/%/%%/g; s/\$/$$/g')\""
    set -- "$UNITS"/pompom-*.service
  fi
  for f in "$@"; do
    [ -f "$f" ] && grep -qF -- "$word" "$f" && return 0
  done
  return 1
}
# A command given at most OPEN_WAIT seconds (a launchd or systemd that does not answer must not
# hold the install, and its lock, for ever); its own exit, or 124 when it was ended.
bounded() {
  (cd / && unset POMPOM_VAULT && exec "$@") </dev/null &
  pid=$!
  waited=0
  while kill -0 "$pid" 2>/dev/null; do
    if [ $waited -ge "$OPEN_WAIT" ]; then
      kill "$pid" 2>/dev/null || :
      say "Pompom is taking a while to answer: run pompom open in a minute."
      return 124
    fi
    sleep 1
    waited=$((waited + 1))
  done
  wait "$pid"
}
if [ $run_init = no ] && [ -n "$was" ] && [ $OPEN_AFTER = yes ] && [ $TOOLS = yes ] && [ -n "$notebook" ]; then
  cmd=$LINK
  [ "$(readlink "$LINK" 2>/dev/null)" = "$DATA/current/bin/pompom" ] || cmd=$DATA/current/bin/pompom
  say ""
  # A Mac before macOS 26 needs Pompom's address added for Safari (docs/local-name-plan.md): asked
  # here, with the terminal, since the open below has none. A no already given is not asked again.
  if [ $OS = darwin ] && [ ! -e "$DATA/local-name.json" ] && (exec <"$TTY_PATH") 2>/dev/null; then
    (cd / && unset POMPOM_VAULT && exec "$cmd" local-name <"$TTY_PATH") || :
  fi
  # Exit 3: Pompom is not running for that notebook.
  opened=0
  bounded "$cmd" open || opened=$?
  if [ $opened -eq 3 ] && has_login_service "$notebook"; then
    bounded "$cmd" start && bounded "$cmd" open || :
  fi
fi
