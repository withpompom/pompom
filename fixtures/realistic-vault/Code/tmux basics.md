---
tags:
  - code/tools
---

# tmux basics

Prefix is ctrl-a (remapped from ctrl-b in `.tmux.conf`). #code/tools

Split pane: prefix then `%` (vertical) or `"` (horizontal). Detach: prefix then `d`. Attach back: `tmux attach -t [session-name]` or just `tmux a` if only one session.

```
# in .tmux.conf
unbind C-b
set-option -g prefix C-a
```

Keep forgetting: `tmux list-sessions` to see what's running. New session: `tmux new -s name`.
