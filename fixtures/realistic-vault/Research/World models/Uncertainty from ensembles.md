---
tags:
  - research/world-models/latent
status: draft
---

# Uncertainty from ensembles

## Setup

Started with 5 dynamics heads branching off the shared encoder. Each head is a small MLP that predicts the next latent state conditioned on the current latent and action. The idea: if all 5 heads agree, we're in a familiar region of the state space; if they disagree, the planner should be uncertain and maybe avoid that action or request more information.

Trained them jointly with the standard world model loss, no explicit diversity regularization. Fast to compute, just forward pass through 5 small networks, and doesn't require sampling like [[Stochastic vs deterministic latents]] approaches do. We're using deterministic latents anyway because they're easier to plan with.

## Disagreement signal

For each predicted next state, compute the variance across the 5 heads:

$$\sigma^2_t = \frac{1}{5} \sum_{i=1}^{5} (\hat{z}^{(i)}_t - \bar{z}_t)^2$$

where $\bar{z}_t = \frac{1}{5} \sum_i \hat{z}^{(i)}_t$. Pass this to the planner as a cost term. Also tracked the disagreement depth-wise across a rollout to see if uncertainty accumulates over time.

Tested on the soft gripper pushing task. Expected: high disagreement near object boundaries or occlusions, low disagreement during smooth single-object pushes.

## Problem

The heads are too correlated. Measured pairwise cosine similarity on the predicted latents and got 0.84-0.91 across most pairs. They're all seeing the same encoder features, learning nearly identical functions. The disagreement signal is noisy and doesn't actually tell us where the model is uncertain.

Tried dropout on the encoder but that just hurt overall accuracy. Read that [[Why does rollout drift]] happens after ~12 steps anyway, so maybe the uncertainty is getting swamped by systematic drift rather than genuine aleatoric uncertainty.

Need either: (1) explicit diversity loss during training, (2) stochastic heads instead, or (3) accept that this cheap ensemble approach won't work and try something else. Priya suggested variational inference but that's a bigger rewrite. Going to try diversity regularization first, L2 penalty on head similarity or something. Also want to check if the heads are actually different on out-of-distribution actions, not just correlated noise.
