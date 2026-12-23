---
id: ppdctmps8f
tags:
  - code/tools
---

Keeping stable eval environment in parallel checkout - don't want experiments to break the metrics run. Set up worktree for main branch evaluation code, switch back to dev for hacking.

```bash
git worktree add ../eval-stable main
cd ../eval-stable
python scripts/evaluate.py
```

Saves rebuilding environments and reruns. Main thing: remember to prune old worktrees or they clutter the place.
