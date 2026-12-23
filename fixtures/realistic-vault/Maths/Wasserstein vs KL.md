---
id: hgdcc5tmgr
tags:
  - maths
  - maths/probability
---

# Wasserstein vs KL

## The problem

When I'm training a world model with Priya's loss, we're matching a predicted distribution over next states to a true (empirical) distribution. The standard move is to use [[KL divergence]] - it's differentiable, it's what everyone uses for VAEs and diffusion models. But there's a catch that keeps biting me: when the predicted and true distributions have disjoint support (zero overlap), KL blows up to infinity or gives useless gradients.

This matters for robotics. Early in training, my model might predict the gripper stays at x=0.5 with high confidence, while the real trajectory goes to x=0.8. These are separate regions. KL(p_true || p_predicted) will be infinite because p_true puts mass where p_predicted is near zero. Even worse, the gradient vanishes - there's nothing to push the predicted mean towards the truth if the predicted distribution doesn't even overlap with the data.

The forward vs reverse asymmetry of KL (see [[Why KL is asymmetric]]) makes this worse. If I use KL(p_true || p_pred), I get mode-covering: the model tries to spread itself to cover everywhere the data is, which wastes probability mass. If I reverse it to KL(p_pred || p_true), I get mode-seeking but still no gradient signal when support is disjoint.

Wasserstein distance, especially Wasserstein-1, handles this gracefully. It doesn't require overlap. It asks: what's the minimum cost to move probability mass from one distribution to the other?

## Disjoint support example

Simplest case: one-dimensional.

True distribution: a point mass at x = 5.
Predicted distribution: a point mass at x = 0.

| Metric | Value | Gradient w.r.t. predicted mean |
|--------|-------|--------------------------------|
| KL(p_true \|\| p_pred) | ∞ | undefined |
| KL(p_pred \|\| p_true) | ∞ | 0 (no gradient) |
| Wasserstein-1 | 5 | -1 (clear signal) |

This is the core of it. With KL, I have nothing to learn. With Wasserstein-1, I get a finite distance and a sensible gradient pushing the predicted mass towards the true mass.

In practice with robotics trajectories, this happens constantly. The model's prediction early in training is typically sharp and wrong; the data is sharp and correct. They miss each other. KL silently fails. Wasserstein works.

## Wasserstein-1 in 1D

In one dimension, Wasserstein-1 has a clean closed form. For cumulative distributions $F$ and $G$:

$$W_1(p, q) = \int_0^1 |F^{-1}(u) - G^{-1}(u)| \, du$$

For two Gaussians with means $\mu_p, \mu_q$ and standard deviations $\sigma_p, \sigma_q$, it's:

$$W_1(\mathcal{N}(\mu_p, \sigma_p^2), \mathcal{N}(\mu_q, \sigma_q^2)) = |\mu_p - \mu_q| + |\sigma_p - \sigma_q|$$

Much simpler than KL, no special functions, and crucially: the gradient is always there. If my predicted mean is wrong, the term $|\mu_p - \mu_q|$ gives me a strong signal.

The intuition from [[Optimal transport basics]] (haven't written that yet but should) is that we're solving a transport problem: what's the cheapest way to move mass? It's geometric, not information-theoretic. A small shift in location has small cost, even if the distributions barely overlap.

> [!tip]
> In higher dimensions, computing Wasserstein-1 exactly is expensive (that's the optimal transport problem). But for Gaussians, there are efficient approximations, and for empirical samples, you can use Sliced Wasserstein or the minibatch approach Priya showed me.

## What I'd actually use

For the world model loss, I'm thinking:

1. Per timestep prediction, I care about matching both mean and variance of next-state distribution. Wasserstein-1 for Gaussians gives me both in one metric.

2. I should stack losses across the trajectory: $\sum_t W_1(p_t^{pred}, p_t^{true})$. This avoids the average loss hiding per-timestep failures - point Priya made in [[Priya 的建议]].

3. Keep auxiliary losses (e.g., reconstruction on ground truth next state) but weight the Wasserstein-1 heavily.

4. Log both Wasserstein and KL for comparison during training. I suspect KL will look artificially low early on (because of mode-seeking suppressing the penalty for being far away), while Wasserstein stays honest.

The asymmetry of KL (see [[Why KL is asymmetric]] again) is not an issue for Wasserstein - it's symmetric by definition. I'm measuring a distance, not a divergence. That's worth something.

One more thing: Wasserstein is also the "right" metric from the perspective of [[Information gain vs KL]] - no direct link, but the same instinct about matching distributions in a way that respects geometry rather than probability mass. In active learning you're trying to gain information, but in supervised prediction of dynamics, you're trying to match state space, not information. Different objectives, different metrics.
