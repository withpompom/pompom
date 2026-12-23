---
tags:
  - work/meeting
  - todo
date: 2026-08-14
attendees: [Priya, Qiao]
---

Priya wants to merge the eval code by end of month. Discussed the config setup - she's been running with batch_size=32 on the A100s, which is fine, but we should document the data normalization steps clearly since Wei's been asking about reproducibility. The checkpoint loading logic needs a comment explaining why we're skipping the first 5 frames (artifacts from the gripper initialization).

## Eval code

Main thing: the metrics dict needs to stay consistent across runs. Right now we're computing MSE on pixel space, L2 on latent space, and action prediction error. Priya will add the trajectory-level metrics (success rate, longest continuous prediction before divergence). She's also handling the visualization code - trajectories overlaid on video.

One config thing: make sure we're using the same normalization as training. She's going to add a validation check that halts if means/stds don't match the training stats file.

```python
# Load checkpoint and validate config
ckpt = torch.load(checkpoint_path)
assert ckpt['config']['latent_dim'] == config.latent_dim
stats = json.load(open(config.stats_file))
assert stats['data_mean'].shape == (channels, height, width)
```

## Experiment split

We have 10 test sequences. Priya takes sequences 1-5 (varied lighting, the ones with the Sichuan sauce bottle manipulation that's been tricky). I'll handle 6-10. She'll also run the ablation on temporal window length - that's critical for the diffusion policy comparison we did at [[2026-07-22 Reading group diffusion policy#Paper summary]].

- [x] Agree on sequence split
- [ ] Priya: temporal ablation (window = 4, 8, 16)
- [ ] Me: generalization test (unseen object categories)
- [ ] Both: compile final metrics table

## Deadlines

End of August for complete results. Paper draft needs metrics and figs by Sept 1. Priya's worried about turnaround time but the ablation runs are mostly waiting on GPU time, not human time. We'll sync again Aug 28 to review preliminary results.
