---
tags:
  - code/tools
---

always run with `-avzP` first to check. then dry run: `--dry-run` before actually syncing checkpoints from the cluster. use `--exclude` to skip cache/ and .git/ directories (massive waste of bandwidth). have [[ssh config]] sorted so rsync over ssh just works without thinking about it.

```bash
rsync -avzP --exclude='cache/' --exclude='.git/' --dry-run user@gpu-node:/path/to/checkpoints ./local/
```

remove `--dry-run` when confident. also remember: `-a` is recursive + preserves perms, `-v` verbose, `-z` compress, `-P` shows progress and resumes partial transfers.
