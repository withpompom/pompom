---
status: active
---

## Config

Save the config before submitting to the cluster. Not as a screenshot, not in my head. YAML file, versioned, reproducible. Check:

- [ ] Model architecture: latent dim, encoder layers, KL scale (watch this one)
- [ ] Data pipeline: batch size, sequence length, action alignment
- [ ] Learning rate schedule: warmup steps, decay, final lr
- [ ] Optimizer: Adam beta1/beta2, weight decay
- [ ] Eval dataset: path, split, size

This sounds obvious but after [[Run 14 diverged]] I learned the hard way. The config should live in `configs/` with a timestamp. I should be able to reproduce it exactly six months later just by reading the file. If I tweak anything mid-run (don't, but if I do), I document it in the notes immediately.

One thing: make absolutely sure the seed is in the config file, not passed as an argument. Marta restarted the cluster mid-run once and the seed got lost. Everything diverged downstream.

## Logging

WandB project set up before launch. Table name should include the date and model type: `world-models-24-jan-gru`. Commit hash logged (use `git rev-parse HEAD`). Seed logged to the run name or config, somewhere I can find it later.

Log these metrics every 50 steps minimum:
- Training loss (reconstruction + KL)
- KL term separately (this one bites me)
- Reconstruction loss on train vs validation
- Learning rate (if schedule is active)
- Gradient norm

If the run is long (more than 100k steps), log sample reconstructions as images every 5k steps. Not for vanity: you catch mode collapse and data bugs early. I learned this after [[失败的 run 记录]] when run 11 was training perfectly on the loss but actually predicting pure noise.

Test the eval hook locally first. Nothing worse than discovering your eval code is broken at step 50k when you can't interrupt.

## Checkpoints

Save every 10k steps, not every epoch. Steps are reliable; epochs are ambiguous when the data loader might shuffle weirdly (ask me how I know).

- [x] Checkpoint path is on fast local storage or network drive, not slow NFS
- [ ] Checkpoints include model weights, optimizer state, and step counter
- [ ] Latest checkpoint symlinked to `checkpoints/latest.pt` for easy restart
- [ ] After 50k steps, delete old checkpoints to save space (keep every 20k, not every 10k)

If I need to restart, the script should resume from the latest checkpoint and continue logging to the same WandB run. Test this locally on a tiny dummy run first.

If something looks odd in the loss curve, check [[Debug checklist#Loss looks strange]]. Sometimes it's not the model; sometimes it's normalisation or action alignment in the data pipeline.

## Resources

Disk space: a typical run with checkpoints and eval images eats 200-300 GB. Check available space before launching:

```bash
df -h /scratch
du -sh checkpoints/ logs/
```

Memory: for the model, batch size 32, sequence length 64, I need roughly:

```
latent_dim=128: 12 GB GPU
latent_dim=256: 18 GB GPU
```

If it's a long run (200k+ steps), it might take 3-5 days. That's fine but tell the cluster job scheduler to request enough wall time. Nothing frustrates more than a job killed at 195k steps because the time limit hit.

CPU cores for data loading: set `num_workers=4` or 8 depending on bottleneck. Monitor with `nvidia-smi` and `top` in parallel.

## After launch

Once the job is running:

- [ ] First 10 minutes: check WandB logs appear, loss is reasonable (not NaN, not flat)
- [ ] At 500 steps: check a sample reconstruction on WandB. Is it learning anything or just predicting the mean?
- [ ] At 5k steps: loss should be dropping. If it's not, kill it and debug

Keep a terminal open with `tail -f logs/train.log` for the first hour. Early failures are almost always config issues or data bugs, not mysterious downstream problems.

If I'm away: set a Slack notification via WandB for NaN loss. Saves catching a dead run hours later.

Don't touch the code while it's running. Seriously. If I find a bug, make a note, finish the run, then fix it for the next one. Restarting with new code ruins the comparison.

Call 妈妈 on Sunday regardless of how the run is going. She'll ask if I'm sleeping enough. The answer is no, but saying it aloud helps.

#research #todo
