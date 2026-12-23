---
id: b8chsr3k69
tags:
  - research/world-models
  - todo
status: active
project: World models
---

## Symptoms

Latent rollouts started producing NaNs around step 40k in the training loop. The model was learning fine up to that point - reconstruction loss steady, KL not obviously broken. Then suddenly tensors everywhere were NaN. Similar pattern to [[Run 14 diverged]], so didn't immediately panic, but this time it's not the KL blowing up on its own.

Looked at the actual prior output: log_std was exploding. Like, 50+. That's the culprit. The prior network is predicting completely unreasonable variances, which then feeds into the KL computation and you get log(exp(50)) = inf pretty quickly.

## What I checked

- [x] Data normalisation - inputs look fine, no sudden shift at step 40k
- [x] Learning rate schedule - warmup is running, not skipped this time
- [x] Action alignment - checked a few rollouts, actions lining up correctly with observations
- [x] Overfit-one-batch test - single batch trains cleanly without NaNs for 5k steps, so it's not a fundamental architecture issue
- [x] [[Debug checklist]] - went through the usual suspects

The prior network itself isn't exploding during training on the data. But when you start doing latent rollouts (feeding the model's own predictions back), the posterior collapses after a few steps because the model is uncertain, log_std grows to compensate, and then we're in numerical hell.

Clamping log_std to [-5, 5] should keep variance in a sane range. Simple fix, might lose some expressivity but better than crashing.

```python
log_std = torch.clamp(log_std, -5.0, 5.0)
```

## Next

- [ ] Run with log_std clamp, monitor latent rollout stability to step 50k+
- [ ] Check if we're actually using the full variance range in earlier steps - maybe clamp is too restrictive
- [ ] If it works, think about whether we should be regularising the prior differently during rollouts
