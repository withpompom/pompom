---
id: 4pmpqrpy0z
status: active
---

# Why does rollout drift

## What I see

Open-loop rollouts from the learned world model stay plausible for about 12 steps, then diverge visibly. By step 20-30 the predicted gripper position and object state are nonsense. This is consistent across test sequences and different model checkpoints.

The error compounds. Small mistakes in predicted gripper pose feed into the next step's encoder, which shifts the posterior, which predicts a different action distribution, which cascades. After a dozen steps you're in a region of latent space the model never saw during training.

Gripper pose itself seems under-represented in the latent. The model learns object dynamics reasonably well but struggles to track fine gripper configuration through occlusions. When the gripper is partially hidden by the cloth, the posterior has less signal to correct drift in pose estimate.

## Hypotheses

First: compounding error is just how it is. Single-step prediction is good; multi-step open-loop is hard. Maybe we need closed-loop rollouts or scheduled sampling during training.

Second: posterior-prior mismatch. At test time we don't have the true next observation, so we sample from the prior. The prior might not match the posterior distribution learned during training. See [[Representation collapse]] - we've had variance collapse before.

Third: the latent doesn't encode gripper pose robustly enough. We're training on trajectories where gripper position is always observed, but the model doesn't dedicate enough capacity to tracking it explicitly. [[Multi-step loss weighting|multi-step loss weighting]] might help by penalising later steps more.

## Cheap tests

- [ ] Try [[world model rollout drift#Multi-step loss]] with exponential decay on loss weight. Does later horizon learning improve drift?
- [ ] Ablate: what if we condition every step on true gripper pose at test time? Does the rollout stay stable?
- [x] Check prior variance on step 15. Is it collapsing?
- [ ] Look at latent trajectory plots - do we leave the training manifold visibly around step 12?

See [[Why do my rollouts drift]] for the broader investigation.

#research/world-models/latent #research
