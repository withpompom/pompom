---
id: gketc70j1b
---

# KL divergence

## Definition

KL divergence $KL(p \parallel q)$ measures how much $q$ diverges from $p$. Start from the expected log-ratio:

$$KL(p \parallel q) = \mathbb{E}_{x \sim p}[\log p(x) - \log q(x)] = \mathbb{E}_{x \sim p}\left[\log \frac{p(x)}{q(x)}\right]$$

This is always non-negative, $KL(p \parallel q) \geq 0$, and equals zero only when $p = q$ almost everywhere. The proof uses [[Jensen inequality]]: since $\log$ is concave, Jensen's inequality flips:

$$\mathbb{E}_{x \sim p}\left[\log \frac{p(x)}{q(x)}\right] \geq \log \mathbb{E}_{x \sim p}\left[\frac{p(x)}{q(x)}\right] = \log \int p(x) dx = \log 1 = 0$$

The key asymmetry, $KL(p \parallel q) \neq KL(q \parallel p)$, comes from where the integral is weighted. See [[Why KL is asymmetric]] for why this matters in fitting world models.

KL can also be written in terms of cross entropy. If $H(p, q) = -\mathbb{E}_{x \sim p}[\log q(x)]$ is the cross entropy and $H(p) = -\mathbb{E}_{x \sim p}[\log p(x)]$ is the entropy, then:

$$KL(p \parallel q) = H(p, q) - H(p)$$

So minimising cross entropy on real data (which has distribution $p$) is the same as minimising KL to that distribution. See [[Cross entropy and NLL]] for the connection to negative log-likelihood.

#maths #maths/probability

## Gaussian closed form

For Gaussians, KL has a closed form. If $p = \mathcal{N}(\mu_p, \Sigma_p)$ and $q = \mathcal{N}(\mu_q, \Sigma_q)$, then:

$$KL(p \parallel q) = \frac{1}{2}\left[\log\frac{\det \Sigma_q}{\det \Sigma_p} + \text{tr}(\Sigma_q^{-1}\Sigma_p) + (\mu_q - \mu_p)^T \Sigma_q^{-1}(\mu_q - \mu_p) - d\right]$$

where $d$ is the dimension. For a diagonal covariance with $\Sigma_p = \text{diag}(\sigma_p^2)$ and $\Sigma_q = \text{diag}(\sigma_q^2)$:

$$KL(p \parallel q) = \sum_{i=1}^{d}\left[\log\frac{\sigma_{q,i}}{\sigma_{p,i}} + \frac{\sigma_{p,i}^2 + (\mu_{p,i} - \mu_{q,i})^2}{2\sigma_{q,i}^2} - \frac{1}{2}\right]$$

If $q$ is a standard normal $\mathcal{N}(0, I)$, common as a prior in VAEs, this simplifies to:

$$KL(\mathcal{N}(\mu, \sigma^2) \parallel \mathcal{N}(0, I)) = \frac{1}{2}\sum_i\left[\mu_i^2 + \sigma_i^2 - 1 - \log \sigma_i^2\right]$$

Useful to remember for quick calculations when debugging the loss.

## Forward vs reverse

The asymmetry of KL has real consequences for how you fit a model to data. Forward KL, $KL(p_{\text{data}} \parallel q_{\text{model}})$, puts high cost on places where $p_{\text{data}}$ is high but $q_{\text{model}}$ assigns low probability. This forces the model to cover all modes of the data, mode-covering behaviour. Reverse KL, $KL(q_{\text{model}} \parallel p_{\text{data}})$, puts high cost where $q_{\text{model}}$ is high but $p_{\text{data}}$ is low, penalising high probability anywhere the model shouldn't. This is mode-seeking: the model picks one or a few modes and ignores the rest.

| | Forward KL | Reverse KL |
|---|---|---|
| Divergence | $\mathbb{E}_{x \sim p_{\text{data}}}[\log p_{\text{data}}/q_{\text{model}}]$ | $\mathbb{E}_{x \sim q_{\text{model}}}[\log q_{\text{model}}/p_{\text{data}}]$ | 
| Sampling from | $p_{\text{data}}$ | $q_{\text{model}}$ |
| Behaviour | Mode-covering | Mode-seeking |
| Tractability | Hard (need samples from data) | Easier (sample from model) |

> [!tip]
> For world models in manipulation, reverse KL (mode-seeking) can be a problem: the learned model might collapse to one plausible trajectory even when multiple outcomes are possible after the gripper closes. This is one reason we're careful about the fit.

For variational inference (VAE, [[ELBO]]), we use reverse KL because we can't easily sample from the true posterior. This is why the KL term in the ELBO drives the posterior $q$ to concentrate near the prior instead of spreading over all explanations compatible with the data.

## Where it shows up in my work

In the learned world model for soft gripper manipulation, KL appears in two places:

1. **Variational posterior.** The latent dynamics $z_t$ are inferred via [[ELBO]] with a Gaussian prior and learned posterior. The KL between posterior and prior regularises the latent space. Right now I'm fighting with [[KL balancing]]: the posterior keeps collapsing to the prior early in training, losing information about the gripper's deformation state. Tried scaling the KL weight down to 0.2 (keeping reconstruction at 0.8) but it doesn't help much.

2. **Metric for model quality.** When comparing two candidate world model architectures, KL to an empirical distribution of rollouts tells you how well the model captures the behaviour variance. Forward KL is expensive (need to sample and reweight), so I compute reverse KL by sampling from the learned model and comparing to held-out data, cheaper but biased towards mode-seeking fits.

Also appears implicitly in [[Cross entropy and NLL]] when computing negative log-likelihood on the test set, and in the theoretical loss when we derive [[ELBO]].
