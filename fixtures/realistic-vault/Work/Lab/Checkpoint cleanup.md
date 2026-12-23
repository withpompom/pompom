---
tags:
  - work/admin
---

# Checkpoint cleanup

## The problem

Scratch is at 94%. Most of that is old checkpoints from sweeps. Need to be ruthless. The issue is we save every N steps during training, but keep 99% of them after the run ends. For the paper runs especially, we only care about the final checkpoint anyway.

Went through and identified ~500GB of junk. Tom's latest sweep alone has 47 checkpoints per run. Even with [[SLURM basics]] array jobs running cleanly, we're burning space keeping intermediate states we'll never touch again.

Talked to Marta about the policy. She agreed we need something automatic before [[Cluster down again]] happens again and we lose a full week of compute because we can't submit jobs.

## Script

Wrote a cleanup script that runs post-job. Goes through each run directory and keeps only:
- The checkpoint with best validation loss
- The final checkpoint (in case it's different)
- Deletes everything else

```python
import os
import re
from pathlib import Path

def cleanup_checkpoints(run_dir, keep_best=True):
    ckpt_dir = Path(run_dir) / 'checkpoints'
    if not ckpt_dir.exists():
        return
    
    ckpts = sorted(ckpt_dir.glob('*.pt'))
    if not ckpts:
        return
    
    metrics = {}
    for ckpt in ckpts:
        try:
            step = int(re.search(r'step_(\d+)', ckpt.name).group(1))
            metrics[ckpt] = step
        except:
            pass
    
    to_keep = {max(metrics, key=metrics.get)}
    
    if keep_best:
        best = find_best_by_loss(ckpt_dir)
        if best:
            to_keep.add(best)
    
    for ckpt in ckpts:
        if ckpt not in to_keep:
            ckpt.unlink()
```

Just integrated it into our job submission wrapper so it runs automatically after SLURM jobs complete.

## New rule for the group

Going forward: for any experiment tracked in the paper runs folder, only the final checkpoint gets saved. Everything else is temporary and will be purged weekly.

For active sweeps outside the paper work, keep best + final. Marta will document this in the lab wiki.
