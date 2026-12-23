---
tags:
  - paper
  - research/world-models
authors: "Kingma, Welling"
year: 2013
venue: ICLR 2014
read: 2024-10-23
---

# VAE

## ELBO

Keep forgetting this when reading through world model code. The derivation is straightforward but the KL term keeps slipping out of my head.

Start from $\log p(x)$. Introduce latent $z$:

$$\log p(x) = \log \int p(x|z) p(z) \, dz$$

Now the trick: introduce variational distribution $q(z|x)$ and use Jensen's inequality on the log of an expectation:

$$\log p(x) = \log \mathbb{E}_{q(z|x)} \left[ \frac{p(x|z)p(z)}{q(z|x)} \right] \geq \mathbb{E}_{q(z|x)} \left[ \log \frac{p(x|z)p(z)}{q(z|x)} \right]$$

This lower bound is the ELBO:

$$\text{ELBO} = \mathbb{E}_{q(z|x)} [\log p(x|z)] - \text{KL}(q(z|x) \| p(z))$$

The gap between $\log p(x)$ and ELBO is exactly $\text{KL}(q(z|x) \| p_{\text{true}}(z|x))$, which is why optimising ELBO makes the encoder approximate the true posterior. See [[ELBO]] for the full derivation.

#paper

## Reparameterisation

The issue with $\nabla_{\phi} \mathbb{E}_{q_{\phi}} [f(z)]$ is that you can't differentiate the expectation directly - the samples depend on $\phi$ but you can't backprop through sampling.

Solution: rewrite the sampling operation. Instead of $z \sim \mathcal{N}(\mu_{\phi}, \sigma_{\phi})$, write:

$$z = \mu_{\phi} + \sigma_{\phi} \odot \epsilon, \quad \epsilon \sim \mathcal{N}(0, I)$$

Now the randomness is in $\epsilon$, which doesn't depend on $\phi$. You can backprop through the deterministic transformation and gradient flows through $\mu_{\phi}$ and $\sigma_{\phi}$ cleanly.

Alternative: score function estimator, but that's much higher variance. See [[Reparameterisation trick#Score function alternative]].

## Where it shows up in Dreamer

In [[Dreamer v1]], [[PlaNet]], and [[DreamerV3]], the world model has a state encoder $q_{\phi}(s_t | o_t)$ that's typically a Gaussian. You sample latents at every step to imagine forward trajectories. The reparameterisation trick lets you backprop policy gradients through those samples.

The ELBO shows up in the dynamics loss: reconstruction of next observation plus KL divergence to a prior over latents. Easy to forget the KL when reading code - it's there as a regulariser on the latent. In [[DreamerV3]] they have free bits and KL balancing to tune it properly.
