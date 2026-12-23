---
tags:
  - code
  - code/python
---

# pdb and breakpoint

## Basics I forget

`u` (up) and `d` (down) to move through the stack. Always forget this. `pp` for pretty-print, `p` for quick print. `interact` drops you into a Python REPL at that breakpoint - actually useful when you need to run multiple commands and don't want to keep typing `p variable_name`.

`n` next line, `s` step into function, `c` continue. `l` list code around current location. `b` to set new breakpoints, `cl` to clear them.

```python
import pdb; pdb.set_trace()
# or in Python 3.7+
breakpoint()
```

The `breakpoint()` thing is cleaner but needs `PYTHONBREAKPOINT=ipdb.set_trace` if you prefer ipdb (better completion). Otherwise defaults to pdb.

#code

## Post-mortem

When something crashes, don't just read the traceback. Drop into post-mortem:

```python
import pdb, sys
try:
    your_code()
except Exception:
    pdb.post_mortem(sys.exc_info()[2])
```

Then you're in the debugger at the exact line that failed. Can inspect local variables, walk the stack with `u` and `d`, understand what actually went wrong rather than guessing from the error message.

## Inside workers

The nasty one: using `breakpoint()` inside a PyTorch DataLoader with `num_workers > 0`. The worker process tries to attach to stdin and hangs everything. [[DataLoader workers hang]] taught me this the hard way.

Workaround: set `PYTHONBREAKPOINT=0` before running, or use conditional debugging:

```python
import os
if os.environ.get('DEBUG_WORKER'):
    breakpoint()
```

Then `DEBUG_WORKER=1 python train.py` when you actually need it. Or just use logging and [[tmux basics]] - split a window, tail the log in one pane, run training in another. Less interactive but at least nothing freezes.

Alternatively: `num_workers=0` for debugging. Obvious but easy to forget.
