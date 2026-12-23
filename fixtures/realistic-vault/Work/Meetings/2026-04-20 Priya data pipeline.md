---
date: 2026-04-20
attendees: [Qiao Lin, Priya]
---

# 2026-04-20 Priya data pipeline

## Problem

The corrupted shard from last week killed two full episodes of gripper training data. We lost rollouts 47-54 from the Sim2Real batch, plus metadata. Priya was furious (rightfully). Current setup spreads episodes across shards in a way that makes partial corruption unrecoverable. We need better isolation.

Went back to [[2026-04-13 Lab meeting]] notes - that was already a mess with the cluster outage. Can't afford more data loss while reruns are still pending.

## New layout

One HDF5 file per episode. Each file contains:
- `/episode_metadata`: timestamps, gripper config, env params
- `/observations`: raw images (RGB + depth), shape (T, 480, 640, 4)
- `/actions`: gripper joint angles + grip force, shape (T, 7)
- `/rewards`: scalar per timestep
- `/episode_info`: success flag, rollout_id, date

Naming convention: `rollout_{rollout_id:04d}_episode_{episode_num:03d}_{timestamp}.h5`

File size should be ~200-300 MB per episode at 30fps, 100 timestep max. Storage overhead is acceptable.

```python
# Basic structure check
with h5py.File(filename, 'r') as f:
    assert 'episode_metadata' in f
    assert f['/observations'].shape[0] == f['/actions'].shape[0]
```

## Migration

- [x] Priya writing the conversion script this week
- [ ] Test on historical data (rollouts 1-46)
- [ ] Validate checksums before deleting old shards
- [ ] Update data loading pipeline in training code
- [ ] Document schema in lab wiki

Priya will handle the actual migration. I need to update the dataloader and push to main branch by end of month. Tom should test with his current training job once merged.

#work/meeting #work
