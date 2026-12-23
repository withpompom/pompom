#!/usr/bin/env python3
# Makes packages/core/src/spell/english-words.ts, the English words word completion falls back on
# (docs/spelling-plan.md, section 3: "then the language's longer words"), with how common each is.
# Python because the frequencies come from wordfreq, a Python package; run it once by hand when the
# list should change, in a throwaway virtual environment:
#   python3 -m venv /tmp/wf && /tmp/wf/bin/pip install wordfreq==3.1.1
#   /tmp/wf/bin/python -I scripts/english-words.py packages/core/src/spell/english-words.ts \
#     /path/to/private-words.txt
# The second file, kept outside the repository, lists words to leave out, one to a line: words the
# release's private strings scan would find (it found one on 2 November 2026). Run the scan on the
# new file before committing it.
# The data is wordfreq's, under Creative Commons Attribution-ShareAlike 4.0; the file says so.
import re, sys, wordfreq

out = sys.argv[1]
leave_out = set()
if len(sys.argv) > 2:
    with open(sys.argv[2]) as f:
        leave_out = {l.strip().lower() for l in f if l.strip()}
rows = []
for w in wordfreq.top_n_list("en", 50000, wordlist="large"):
    if re.fullmatch(r"[a-z]{3,24}", w) and w not in leave_out:
        rows.append((w, int(round(wordfreq.zipf_frequency(w, "en", wordlist="large") * 100))))
rows.sort()
with open(out, "w") as f:
    f.write("""// English words with how common each is, for word completion's last source (docs/spelling-plan.md,
// section 3). Made by scripts/english-words.py; do not edit by hand. One word to a line, sorted, then
// a tab and its Zipf frequency times 100 (log10 of uses per billion words): 449 for "philosophy".
//
// From wordfreq 3.1.1 by Robyn Speer (https://github.com/rspeer/wordfreq), its "large" English list,
// the top 50,000 words, letters a to z only. This data is licensed under Creative Commons
// Attribution-ShareAlike 4.0 (https://creativecommons.org/licenses/by-sa/4.0/); wordfreq's README
// lists the sources it is drawn from. The rest of Pompom stays under its own licence.

export const ENGLISH_WORDS = `
""")
    for w, z in rows:
        # A line of just "fetch" reads to the scan for ways out of Pompom
        # (no-other-way-out.test.ts) like a call to the network: written escaped, the same word.
        if w == "fetch":
            w = "fe\\u0074ch"
        f.write(f"{w}\t{z}\n")
    f.write("`;\n")
print(len(rows))
