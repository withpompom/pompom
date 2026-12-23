#!/bin/bash
# The Files panel's keys in the real browsers on this Mac, pressed as the user presses them: macOS's own
# key events through System Events, not a test browser's, so a key the browser keeps for itself
# (a menu shortcut) shows up as a failure here. Playwright's browsers have no menus and cannot.
#
#   test/real-browsers/panel-keys.sh [chrome|safari|all]   (default all)
#
# Needs Pompom running (the login service), each browser signed in to it, and once:
#   - System Settings > Privacy & Security > Accessibility: the terminal app (to send keys)
#   - Chrome: View > Developer > Allow JavaScript from Apple Events
#   - Safari: Settings > Advanced > Show features for web developers, then
#     Develop > Allow JavaScript from Apple Events
# macOS asks the first time the terminal controls each browser and System Events: say OK.
# It opens Today, changes nothing in the vault, and puts the column back as it was.
set -u
URL="${POMPOM_URL:-http://127.0.0.1:4747}/#/"
which="${1:-all}"
fails=0

# One line of JavaScript in the browser's front tab, its answer printed.
js() {
  local app="$1" code="$2"
  if [ "$app" = "Google Chrome" ]; then
    osascript -e "tell application \"Google Chrome\" to execute active tab of front window javascript \"$code\""
  else
    osascript -e "tell application \"Safari\" to do JavaScript \"$code\" in current tab of front window"
  fi
}

# What the page shows: the column open or not, its tab, and where the focus is.
STATE="(function(){var c=document.querySelector('.left-col');var t=document.querySelector('.left-tabs .on');var a=document.activeElement;var w=a&&a.closest('.left-col')?'column':a&&a.closest('.cm-editor')?'editor':a?(a.tagName.toLowerCase()):'none';return (c?'open':'closed')+' '+(t?t.textContent.trim():'-')+' '+w+' '+location.pathname;})()"

key() { # key "\\" command  |  key escape
  if [ "$1" = escape ]; then osascript -e 'tell application "System Events" to key code 53'
  else osascript -e "tell application \"System Events\" to keystroke \"$1\" using {$2 down}"; fi
  sleep 0.6
}

check() { # check name expected actual
  if [[ "$3" == $2* ]]; then printf '  ok    %-34s %s\n' "$1" "$3"
  else printf '  FAIL  %-34s got "%s", wanted "%s"\n' "$1" "$3" "$2"; fails=$((fails + 1)); fi
}

run() {
  local app="$1"
  echo "$app"
  if [ ! -d "/Applications/$app.app" ]; then echo "  skipped: not installed"; return; fi
  open -a "$app" "$URL"
  sleep 3
  osascript -e "tell application \"$app\" to activate"
  sleep 0.5
  local first
  if ! first=$(js "$app" "$STATE" 2>&1); then
    echo "  FAIL  cannot run JavaScript in $app: switch on 'Allow JavaScript from Apple Events' (see the top of this script)"
    fails=$((fails + 1)); return
  fi
  if [[ "$first" == *signin* ]]; then echo "  FAIL  $app is not signed in to Pompom: run 'pnpm pompom open' in it first"; fails=$((fails + 1)); return; fi
  local wasOpen=no; [[ "$first" == open* ]] && wasOpen=yes
  # Start closed, the cursor in Today's note.
  js "$app" "(function(){var b=document.querySelector('.left-close');if(b)b.click();var e=document.querySelector('.cm-content');if(e)e.focus();return 'ready';})()" >/dev/null
  sleep 0.6
  check "start: closed, cursor in the note" "closed - editor" "$(js "$app" "$STATE")"
  key '\\' command
  check "Cmd-\\ opens Files, focus in it" "open Files column" "$(js "$app" "$STATE")"
  key escape
  check "Escape returns to the note" "open Files editor" "$(js "$app" "$STATE")"
  key "'" command
  check "Cmd-' shows Contents, focus in it" "open Contents column" "$(js "$app" "$STATE")"
  key escape
  check "Escape returns to the note" "open Contents editor" "$(js "$app" "$STATE")"
  key '\\' command
  check "Cmd-\\ switches back to Files" "open Files column" "$(js "$app" "$STATE")"
  key escape
  # As it was.
  if [ "$wasOpen" = no ]; then js "$app" "(function(){var b=document.querySelector('.left-close');if(b)b.click();return 'closed';})()" >/dev/null; fi
}

[ "$which" = all ] || [ "$which" = chrome ] && run "Google Chrome"
[ "$which" = all ] || [ "$which" = safari ] && run "Safari"
echo
if [ "$fails" -eq 0 ]; then echo "All keys work in the real browsers."; else echo "$fails check(s) failed."; exit 1; fi
