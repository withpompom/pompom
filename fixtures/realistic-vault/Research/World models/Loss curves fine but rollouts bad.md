---
id: z2mvhcya4s
status: active
---

## The puzzle

Model trained on 1-step L2 reconstruction loss looks fine - train and val curves smooth out around step 5, nothing alarming. But when we run 30-step closed-loop rollouts the prediction gets blurry by step 15-20. Actions are sensible (model hasn't collapsed), but spatial detail in the predicted depth and RGB just gets progressively smeared. Tried on three different data seeds, same pattern.

One-step predictions on held-out test set are sharp. So either the learned latent space isn't expressive enough for the state we need at horizon, or we're seeing classical compounding error where small per-step mistakes accumulate in ways the loss doesn't penalise. [[Why does rollout drift]] covers some of this but I need concrete diagnosis.

The posterior looks well-regularised - KL is healthy, not collapsing to zero. But that might be the problem: if the posterior is too informative and the prior too weak, the model learns to just read out from the encoder at each step rather than building genuine predictive structure. #research/world-models

## Hypotheses

- Posterior-prior imbalance: model trusts the encoder too much, doesn't learn robust latent dynamics.
- Latent is under-specified for gripper pose or finger contact state. Rollout drift compounds when we can't predict those properly.
- Multi-step loss would help but we're not using it. [[Multi-step loss weighting|multi-step loss weighting]] shows some improvement though it's noisy.
- Learning rate for the transition model is wrong - dynamics are undertrained relative to decoder.

## Cheap tests to run

- [ ] Anneal posterior weight β down during training, force model to rely more on prior.
- [x] Ablate: train decoder only on 1-step, freeze it, train dynamics on 8-step loss. Check if issue is decoder or transition model.
- [ ] Visualise: extract latent trajectory for a rollout, compare to data trajectory in latent space. Are we drifting off the manifold?
- [ ] Check contact predictions separately - log gripper force estimates during rollout, see if that's where the blur starts.
- [ ] Try #research/world-models/latent bottleneck: smaller latent dim, force compression.
