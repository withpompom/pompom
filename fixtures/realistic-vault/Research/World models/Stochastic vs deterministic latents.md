---
tags:
  - research/world-models/latent
---

## Observations

Been going back and forth on whether to use stochastic or deterministic latents for the gripper project. The trade-off is real and worth documenting.

Stochastic latents (with VAE-style sampling) help when there are multiple plausible futures - clutter, occlusions, deformable objects. The model learns uncertainty and doesn't collapse to a single mode. This is useful for the bin scenarios we've been testing, where a single gripper push can result in different outcomes depending on object friction, orientation, contact points. Priya ran the numbers: on cluttered scenes, stochastic latents give ~15% better prediction accuracy over 32 steps.

Deterministic latents (just learned embeddings, no sampling) are much cleaner for downstream planning. No sampling noise to marginalize over, no KL divergence to tune. Tom's trajectory optimization code runs 2x faster with deterministic latents because the loss landscape is smoother. For single-object pushes on clear surfaces, the accuracy difference vanishes - stochasticity doesn't help if the outcome is nearly deterministic anyway.

The computational cost is also worth noting: stochastic models require more careful training (balancing reconstruction vs KL), and inference involves sampling, which adds variance. Deterministic is just forward pass.

| Scenario | Stochastic | Deterministic |
|----------|-----------|---------------|
| Cluttered bin | Better | Adequate |
| Single push | Equal | Faster |
| Planning | Harder | Easier |
| Training | Finicky | Stable |

## Planning implications

If we go stochastic, we need to either marginalize over the latent samples during planning (expensive) or commit to specific samples and hope they're representative (risky). Deterministic sidesteps this entirely - just optimize the trajectory through the learned latent space.

For the soft gripper, we're mostly doing single-object manipulation anyway. The cluttered bin is future work.

## Verdict for now

Leaning deterministic for paper 1. Simpler pipeline, faster planning, good enough for our current scope. Keep stochastic in mind for when we tackle multiple objects. Also worth comparing how this interacts with [[RSSM vs transformer dynamics]] - the transformer might handle aleatoric uncertainty differently.
