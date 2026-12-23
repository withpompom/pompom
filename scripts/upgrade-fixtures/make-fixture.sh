#!/bin/bash
# Card L (docs/test-patterns-plan.md, section 8): make one upgrade fixture from an old alpha bundle,
# offline, in a Linux VM, as a user of its own (`cardl`, whose real home holds nothing else), with a
# temporary HOME, POMPOM_HOME, cache and vault named explicitly and no provider key. Pompom keeps its
# grants by the account's real home (privacy/grants.ts), so they land in ~/.local/share/pompom and
# go into the fixture from there. Usage: make-fixture.sh <unpacked bundle folder> <label> <out folder>
set -euo pipefail
umask 077
A=$1; N=$2; OUT=$3
REAL=$(getent passwd "$(id -un)" | cut -d: -f6)
W=$REAL/w-$N
rm -rf "$W" "$REAL/.local/share/pompom"; mkdir -p "$W/home"
export HOME=$W/home POMPOM_HOME=$W/home/.pompom POMPOM_CACHE=$W/cache
export POMPOM_NO_DIALOGS=1 XDG_CONFIG_HOME=$W/home/.config XDG_DATA_HOME=$W/home/.local/share
unset ANTHROPIC_API_KEY OPENAI_API_KEY POMPOM_VAULT POMPOM_TOKEN
V=$W/vault
P() { "$A/bin/pompom" "$@" --vault "$V" --cache-dir "$W/cache" --json > /dev/null; }
# The alpha must honour HOME and POMPOM_HOME: nothing of it may land in the VM's real home.
touch "$W/.start"; sleep 1

"$A/bin/pompom" init "$V" --no-service --no-open --cache-dir "$W/cache" --json > "$W/init.json"
# Let the terminal see Private notes, as Settings does: this vault's grants file, owner-only.
ID=$(sed -n 's/^id: *//p' "$V/pompom.yaml" | tr -d '"' | head -1)
[ -n "$ID" ] || { echo "no vault id in pompom.yaml" >&2; exit 3; }
G=$REAL/.local/share/pompom/grants
mkdir -p "$G"; chmod 700 "$REAL/.local/share/pompom" "$G"
printf '{\n  "v": 1,\n  "clients": {\n    "cli": {\n      "granted": true,\n      "revision": 1,\n      "at": %s000\n    }\n  }\n}\n' "$(date +%s)" > "$G/$ID.json"
chmod 600 "$G/$ID.json"
P note new "Plain English" --text=$'---\ntags: [garden]\nstatus: draft\n---\n# Plain English\n\nTomatoes need sun. See [[中文笔记]] and [[Mixed 中英]].\n\n- [ ] water the beds\n'
P note new "中文笔记" --text=$'# 中文笔记\n\n今天天气很好，我们去公园散步。参见 [[Plain English]]。\n\n#花园 #日记\n'
P note new "Mixed 中英" --text=$'# Mixed 中英\n\nSearch must find 机器人 and robots alike. `code` stays.\n\n| a | b |\n| - | - |\n| 1 | 二 |\n'
P folder new "Projects" "Roadmap" --text=$'# Roadmap\n\n1. First\n2. Second\n'
P note new "Secret plans" --folder "Private" --text=$'# Secret plans\n\nThe surprise party is on Friday.\n'
P note new "Tagged private" --text=$'# Tagged private\n\nPayroll numbers. #secret\n'
P settings set private_tags secret
P settings set theme dark
P settings set english british
# Saves, a checkpoint and an edit: recent saves (undo) and history.
H=$("$A/bin/pompom" note headings "Plain English" --vault "$V" --cache-dir "$W/cache" --json | jq -r .hash)
P note write "Plain English" --expected "$H" --text=$'---\ntags: [garden]\nstatus: draft\n---\n# Plain English\n\nTomatoes need sun and water. See [[中文笔记]] and [[Mixed 中英]].\n\n- [ ] water the beds\n- [ ] buy stakes\n' --reason "Added stakes"
P history checkpoint "Plain English"
# A whole change (rename, links updated) and a deletion in the trash.
P note new "Old name" --text=$'# Old name\n\nLinked from [[Roadmap]].\n'
P note rename "Old name" "New name"
P note new "To trash" --text=$'# To trash\n\nGoing away.\n'
P note trash "To trash"
# Tasks, a reminder and a repeating task, in the day's note.
P task add "call the plumber" --on 2026-12-01 --at 9:30am --remind "2026-12-01 09:00"
P task add "water the plants every monday" --on monday
P task add "写周报" --on 2026-12-02
# Captures waiting in the queue.
P capture submit --id fixture-1 --kind text --text "A thought to file later"
P capture submit --id fixture-2 --kind link --url "https://example.com/article"
# Pins, a saved Graph view, an attachment.
P pin add "Projects"
P pin add "中文笔记"
P graph view save "Garden" --text "#garden" --colour tag
printf 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' > "$W/dot.b64"
base64 -d "$W/dot.b64" > "$W/dot.png"
P attach "$W/dot.png"
# Not here: `update set` refuses outside an installed copy (the update state file), so the update
# state is Stream D's own check (card M); proposals have no store of their own before 0.2 (an
# agent's change to your words is a filing suggestion, made only with a model, which this has not).
"$A/bin/pompom" index --vault "$V" --cache-dir "$W/cache" --json > "$W/index1.json" 2>&1 || "$A/bin/pompom" index --vault "$V" --cache-dir "$W/cache" --json > "$W/index2.json"
# A leftover kept-<version> folder of an earlier version, which no build may take for a notebook.
mkdir -p "$POMPOM_HOME/kept-0.1.0-alpha.$N/vault-like"
printf '# Not a note\n' > "$POMPOM_HOME/kept-0.1.0-alpha.$N/vault-like/Inside.md"

stray=$(find "$REAL" -newer "$W/.start" -not -path "$W*" -not -path "$REAL/.local/share/pompom*" -not -path "$REAL/.local/share" -not -path "$REAL/.local" -not -path "$REAL" 2>/dev/null || true)
[ -z "$stray" ] || { echo "the alpha wrote outside its temporary home: $stray" >&2; exit 3; }
mkdir -p "$W/grants"; cp -a "$REAL/.local/share/pompom/." "$W/grants/" 2>/dev/null || true

# What the fixture holds, made by the alpha itself, for the test to compare after the upgrade.
"$A/bin/pompom" capture list --vault "$V" --cache-dir "$W/cache" --json > "$W/expect-captures.json" || true
"$A/bin/pompom" settings show --vault "$V" --cache-dir "$W/cache" --json > "$W/expect-settings.json" || true
"$A/bin/pompom" history list "Plain English" --vault "$V" --cache-dir "$W/cache" --json > "$W/expect-history.json" || true
"$A/bin/pompom" change list --vault "$V" --cache-dir "$W/cache" --json > "$W/expect-changes.json" || true
"$A/bin/pompom" trash list --vault "$V" --cache-dir "$W/cache" --json > "$W/expect-trash.json" || true
"$A/bin/pompom" pins --vault "$V" --cache-dir "$W/cache" --json > "$W/expect-pins.json" || true
"$A/bin/pompom" reminders --vault "$V" --cache-dir "$W/cache" --json > "$W/expect-reminders.json" 2>/dev/null || true
git -C "$V" log --format='%H %s' > "$W/expect-git.txt"
(cd "$V" && find . -path ./.git -prune -o -type f -print | sort | while read -r f; do printf '%s  %s\n' "$(sha256sum "$f" | cut -c1-64)" "$f"; done) > "$W/expect-files.txt"
# A command the alpha failed leaves an empty or broken answer: say which, rather than leave the test
# a JSON parse error.
for f in "$W"/expect-*.json; do
  [ -s "$f" ] && jq -e . "$f" > /dev/null 2>&1 || { echo "the alpha could not answer $(basename "$f" .json | sed 's/^expect-//')" >&2; exit 4; }
done
[ -s "$W/expect-git.txt" ] && [ -s "$W/expect-files.txt" ] || { echo "no git log or file list" >&2; exit 4; }
echo "0.1.0-alpha.$N" > "$W/VERSION"
mkdir -p "$OUT"
tar -C "$W" --exclude='home/.cache' -czf "$OUT/alpha.$N.tgz" vault cache grants home VERSION init.json expect-captures.json expect-settings.json expect-history.json expect-changes.json expect-trash.json expect-pins.json expect-reminders.json expect-git.txt expect-files.txt 2>/dev/null || tar -C "$W" -czf "$OUT/alpha.$N.tgz" .
ls -la "$OUT/alpha.$N.tgz"
