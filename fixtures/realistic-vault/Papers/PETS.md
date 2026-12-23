---
id: s8as38mmv9
tags:
  - paper
  - research/world-models
authors: Chua et al.
year: 2018
venue: NeurIPS
read: 2024-12-14
---

## Summary

PETS uses an ensemble of probabilistic neural networks to perform trajectory sampling for model-based RL. The key insight is separating aleatoric uncertainty (inherent randomness in dynamics) from epistemic uncertainty (model uncertainty from limited data). They sample trajectories from the ensemble and use the disagreement as an exploration signal. #paper

## Ensembles

The ensemble approach keeps pulling me back. They train multiple dynamics models in parallel and sample trajectories from each one. Model disagreement acts as a proxy for where the policy is uncertain about the world. It's intuitive and doesn't require explicit uncertainty estimation like dropout or variational methods.

I keep thinking about how this connects to [[Uncertainty from ensembles]]: the idea is right but I've found in practice that ensemble heads become correlated quickly, especially early in training when you need uncertainty most. PETS sidesteps this partly through trajectory sampling rather than just taking disagreement directly.

Compared to [[PlaNet]] and Dreamer, PETS is more direct about uncertainty. Those models reconstruct pixels so they're forced to learn a full generative model. PETS is just predicting next state, which is cleaner. [[TD-MPC]] made me reconsider this too - you don't always need the decoder overhead, but you do need to know what you're uncertain about.

## What I liked

The separation of aleatoric vs epistemic is clean conceptually. The trajectory sampling means you're not just averaging predictions - you're exploring through the uncertainty in a structured way. The experiments on continuous control are solid. The method is simple enough to implement without too much machinery.

Also: the paper is from 2018 and still holds up. No fancy normalising flows or complex posterior approximations.

## Doubts

How much does ensemble disagreement actually help vs just sampling more trajectories from a single model? The correlation problem seems fundamental - if your ensemble is trained on the same dataset, why would they disagree meaningfully in regions you haven't seen?

The comparison to [[MBPO]] in their later work suggests you need both: uncertainty *and* careful state distribution. Uncertainty alone isn't enough. That feels like PETS is solving half the problem. Also haven't seen this scale well to high-dimensional observations without switching to latent spaces.
