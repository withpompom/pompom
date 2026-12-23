---
id: y0w44kckq5
tags:
  - maths/probability
---

## The problem

When training a VAE or similar latent variable model, we need to optimise the [[ELBO]] with respect to the encoder parameters. The encoder outputs a distribution $q_\phi(z|x)$ (typically Gaussian), and we sample $z$ from it during training.

But sampling is not differentiable. If we just do $z \sim q_\phi(z|x)$ and backprop through it, gradients stop dead. We need them to flow through the sampling operation back to the encoder's parameters $\phi$. This is where reparameterisation saves us.

## The trick

Instead of sampling $z$ directly from $q_\phi$, we sample a noise variable $\epsilon \sim \mathcal{N}(0, I)$ and compute:

$$z = \mu_\phi(x) + \sigma_\phi(x) \odot \epsilon$$

where $\mu_\phi$ and $\sigma_\phi$ are the encoder's outputs (mean and log-variance, say), and $\odot$ is element-wise multiplication. Now the sampling happens in $\epsilon$, which is independent of $\phi$, so gradients flow cleanly through $\mu_\phi$ and $\sigma_\phi$ to $\phi$.

The distribution of $z$ is identical to sampling from $q_\phi$; we've just reparameterised the randomness. This is crucial for [[VAE]] training and shows up everywhere in generative models.

## Score function alternative

Before this trick became standard, people used the score-function (or REINFORCE) estimator:

$$\nabla_\phi \mathbb{E}_{q_\phi}[f(z)] = \mathbb{E}_{q_\phi}[\nabla_\phi \log q_\phi(z) \cdot f(z)]$$

This is unbiased but has extremely high variance, especially when $f(z)$ is the loss. Variance explodes as in any [[蒙特卡洛 sampling]] scheme with a poorly aligned proposal. In practice it needed many samples and careful tuning.

Reparameterisation is lower variance because gradients flow through the deterministic transformation.

## Code sketch

```python
# Reparameterisation
mu, log_sigma = encoder(x)
epsilon = torch.randn_like(mu)
z = mu + torch.exp(log_sigma) * epsilon
loss = -reconstruction(decode(z), x) + kl_divergence(mu, log_sigma)
loss.backward()

# vs score function (rarely used now)
# log_q = dist.log_prob(z)
# loss = log_q * (reconstruction_loss + kl)
# loss.backward()  # much noisier gradients
```

The difference is night and day on real problems. [[Stochastic vs deterministic latents]] discusses when stochastic latents are actually needed vs when deterministic ones work fine.
