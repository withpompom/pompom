---
tags:
  - research/world-models/latent
status: active
---

# Replay buffer composition

## Mixing ratios

Started experimenting with adding 20% teleop demonstrations to the replay buffer, rest from policy rollouts. The idea is to bootstrap learning with human priors on manipulation without relying entirely on self-supervised experience. [[Teleop data collection]] has been the bottleneck anyway - we're maxing out at 50 episodes per day - so mixing makes sense pragmatically.

With 20% demos, early learning is noticeably faster. Loss curves drop steeper in the first 5-10k steps, and the learned world model makes better predictions on reaching tasks initially. Thought this would be the win we needed.

## Observations

But the model is clearly overfitting to demonstration states. Performance on held-out demo trajectories stays excellent, but as soon as the policy explores beyond those regions, predictions degrade. The model has learned a very sharp prior over the state distribution from the teleop data - it's brittle. Tried 10% and 15% ratios; same pattern, just less severe at 10%.

This connects to what I've been seeing with [[Overfitting to teleop demos]]. The model isn't learning generalizable dynamics; it's memorising the narrow manifold of human-operated trajectories. Makes sense statistically but defeats the purpose of learning a world model.

Suspect the issue is that teleop demos cluster in a low-dimensional subspace (humans grasp similarly, approach angles are consistent). The policy needs to explore high-variance regions to develop robustness. Maybe the problem isn't the ratio but how we're weighting the demos during training - currently uniform.

## Open

- Try importance weighting: down-weight demo trajectories that are close to policy rollouts in state space?
- Or separate heads - one model trained on demos, one on policy rollouts, combine predictions?
- Tom suggested data augmentation on demo states (small random perturbations) but that feels like papering over the issue.
- Talk to Priya about this before pushing further. She'll have seen this before.
