---
tags:
  - paper
authors: "Ho, Jain, Abbeel"
year: 2020
venue: NeurIPS
read: 2024-10-28
---

# DDPM

## Forward and reverse process

Forward: add Gaussian noise iteratively over $T$ steps,
$$q(x_t | x_0) = \mathcal{N}(x_t; \sqrt{\bar{\alpha}_t} x_0, (1 - \bar{\alpha}_t) I)$$
where $\bar{\alpha}_t = \prod_{s=1}^{t} \alpha_s$ and $\alpha_s = 1 - \beta_s$. By step $T$ the data is nearly pure noise.

Reverse: train a network to denoise. The reverse process is also Gaussian if we condition on $x_0$:
$$q(x_{t-1} | x_t, x_0) = \mathcal{N}(x_{t-1}; \tilde{\mu}_t(x_t, x_0), \tilde{\beta}_t I)$$

The key insight is that we can write $x_0 = \frac{x_t - \sqrt{1 - \bar{\alpha}_t} \epsilon}{\sqrt{\bar{\alpha}_t}}$ where $\epsilon \sim \mathcal{N}(0, I)$, so the posterior mean becomes a function of $\epsilon$ and $x_t$ alone.

## Simplified loss

Rather than matching means directly, train the network to predict the noise $\epsilon$ added at each step. The VLB (variational lower bound) simplifies to:
$$L_{simple} = \mathbb{E}_{t, x_0, \epsilon} \left[ \| \epsilon - \epsilon_\theta(x_t, t) \|^2 \right]$$

This is equivalent to score matching (see [[Score matching in one page|score matching in one]]). Much cleaner than the full ELBO and works well empirically.

## Sampling

Start from $x_T \sim \mathcal{N}(0, I)$ and iterate:
$$x_{t-1} = \frac{1}{\sqrt{\alpha_t}} \left( x_t - \frac{1 - \alpha_t}{\sqrt{1 - \bar{\alpha}_t}} \epsilon_\theta(x_t, t) \right) + \sigma_t z_t$$
where $z_t \sim \mathcal{N}(0, I)$ and $\sigma_t^2 = \tilde{\beta}_t$.

```python
def sample(model, x_shape, T):
    x = torch.randn(x_shape)
    for t in reversed(range(T)):
        eps_pred = model(x, t)
        x = (x - (1 - alpha[t]) / sqrt(1 - alpha_bar[t]) * eps_pred) / sqrt(alpha[t])
        if t > 0:
            x = x + sqrt(beta[t]) * torch.randn_like(x)
    return x
```

## Notes

Clean and stable. The noise prediction formulation is intuitive for robotics applications - we're learning a denoiser at each timestep. This is the foundation for [[Diffusion Policy]], which conditions the denoising on observations and predicts action trajectories. Need to understand the conditioning mechanism and how it handles multimodal distributions better.
