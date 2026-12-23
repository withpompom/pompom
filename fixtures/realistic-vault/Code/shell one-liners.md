---
id: n74fbxppjh
tags:
  - code/tools
---

# shell one-liners

Quick things I forget and keep re-googling.

Find large files in a directory tree:
```bash
find . -type f -exec ls -lh {} \; | awk '{print $5, $9}' | sort -h
```

Check disk usage by directory:
```bash
du -sh */ | sort -h
```

Process run logs with xargs - extract all experiment IDs:
```bash
find logs/ -name "*.txt" | xargs grep "experiment_id" | awk -F: '{print $NF}' | sort | uniq
```

For pulling metrics from wandb exports, see [[jq recipes]] instead of trying to parse JSON with awk.
