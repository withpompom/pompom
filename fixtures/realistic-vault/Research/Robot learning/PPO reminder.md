---
id: 3n56bp3vdm
tags:
  - research/robot-learning
---

# PPO reminder

[[PPO]]: clipped surrogate objective $\mathcal{L}^{CLIP}(\theta) = \hat{\mathbb{E}}_t[\min(r_t(\theta)\hat{A}_t, \text{clip}(r_t(\theta), 1-\epsilon, 1+\epsilon)\hat{A}_t)]$

Hyperparameters I always forget:
- Learning rate: $3 \times 10^{-4}$ (or $1 \times 10^{-4}$ if unstable)
- Clip range $\epsilon$: 0.2
- Batch size: 64 or 128; n_steps roughly 2048
- Entropy coeff: 0.01, value loss coeff: 0.5
- GAE lambda 0.95, discount 0.99

Usually just works. Boring but reliable for robot tasks.
