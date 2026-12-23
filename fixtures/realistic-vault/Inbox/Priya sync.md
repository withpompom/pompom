---
id: fc9y8kz4g0
tags:
  - inbox
---

# Priya sync

## Dataset

Priya says the synthetic gripper dataset is at 8k trajectories now. She's been running augmentation on the fly which seems to help. I asked if we should wait for 12k before the next round of training, she thinks we're fine starting now, especially since we want to iterate on the model architecture anyway. She did mention the raw video files are eating up storage (about 2TB) so we should set up archival before it becomes a problem.

- [x] Ask Priya about dataset size
- [ ] Check storage quota with Marta

## Eval bug

The eval script is still producing weird numbers. We traced it back: when computing per-timestep metrics, there's an off-by-one error in how we slice the trajectory. The batch loop was indexing from 0 to len-1 but the loss computation was going 1 to len, so everything gets misaligned on rollouts longer than 10 steps. Priya's going to fix it this week. This might also explain [[why is the loss flat]], we could have been computing loss on the wrong part of the trajectory all along.

Quick fix for now:

```python
# Fixed slice logic
for i in range(len(traj) - 1):
    pred = model(traj[i])
    loss += criterion(pred, traj[i+1])
```

- [x] Reproduce the eval bug
- [ ] Priya to push the fix
- [ ] Re-run baselines after fix merged

## Actions

GPU booking: Tom's been hogging the nodes for his SAC experiments. Need to sort out a schedule. Okafor wants this handled by end of week. Priya suggested a shared spreadsheet in the lab wiki, which is sensible. I'll set that up and send round to everyone.

- [ ] Create GPU booking sheet
- [ ] Send to lab + set ground rules
- [ ] Chase Tom about current jobs (can some move to Friday nights?)

Also: Priya needs me to review the soft gripper control law doc before she sends it to Okafor. Remind her Tuesday.
