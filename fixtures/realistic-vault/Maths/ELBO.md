## Setup

Let $x$ be observed data and $z$ a latent variable. We want to do inference: given $x$, what is $p(z|x)$? The problem is that $p(z|x) = \frac{p(x|z)p(z)}{p(x)}$ requires computing $p(x) = \int p(x|z)p(z) \, dz$, which is intractable for most interesting models.

So we introduce a variational approximation $q(z|x)$ and find the one closest to the true posterior $p(z|x)$. The ELBO is our objective: it lower-bounds the log evidence $\log p(x)$ and is tractable to optimize. This is the core of [[變分推斷 notes]].

The key quantities:
- Likelihood: $p(x|z)$
- Prior: $p(z)$
- True posterior: $p(z|x)$ (intractable)
- Variational posterior: $q(z|x)$ (our approximation, tractable)

## Derivation 1 Jensen

Start with the log evidence:
$$\log p(x) = \log \int p(x|z) p(z) \, dz$$

Rewrite the integrand using $q(z|x)$:
$$\log p(x) = \log \int p(x|z) p(z) \frac{q(z|x)}{q(z|x)} \, dz = \log \mathbb{E}_{z \sim q} \left[ \frac{p(x|z)p(z)}{q(z|x)} \right]$$

Now apply [[Jensen inequality]]. The logarithm is concave, so for any random variable $X$:
$$\log \mathbb{E}[X] \geq \mathbb{E}[\log X]$$

Therefore:
$$\log p(x) \geq \mathbb{E}_{z \sim q} \left[ \log \frac{p(x|z)p(z)}{q(z|x)} \right]$$

Expand the log ratio:
$$\log p(x) \geq \mathbb{E}_{z \sim q} \left[ \log p(x|z) + \log p(z) - \log q(z|x) \right]$$

This is the ELBO:
$$\text{ELBO}(q) = \mathbb{E}_{z \sim q} [\log p(x|z)] - \mathbb{E}_{z \sim q} \left[ \log \frac{q(z|x)}{p(z)} \right]$$

The second term is the [[KL divergence]] $\text{KL}(q(z|x) \| p(z))$.

$$\text{ELBO}(q) = \mathbb{E}_{z \sim q} [\log p(x|z)] - \text{KL}(q(z|x) \| p(z)) \quad \#\text{maths #maths/probability}$$

#maths #maths/probability

## Derivation 2 the gap is a KL

The gap between $\log p(x)$ and the ELBO is:
$$\log p(x) - \text{ELBO}(q) = \log p(x) - \mathbb{E}_{z \sim q} \left[ \log \frac{p(x|z)p(z)}{q(z|x)} \right]$$

Rearrange:
$$= \mathbb{E}_{z \sim q} [\log p(x)] - \mathbb{E}_{z \sim q} \left[ \log \frac{p(x|z)p(z)}{q(z|x)} \right]$$

$$= \mathbb{E}_{z \sim q} \left[ \log p(x) - \log p(x|z) - \log p(z) + \log q(z|x) \right]$$

$$= \mathbb{E}_{z \sim q} \left[ \log \frac{q(z|x)}{p(z|x)} \right]$$

since $\log p(x) = \log p(x|z) + \log p(z) - \log p(z|x)$.

This is exactly $\text{KL}(q(z|x) \| p(z|x))$.

> [!note]
> The gap is the forward KL to the true posterior. This means: optimising the ELBO makes $q$ closer to the true posterior, but we can never reach it perfectly (the gap is always non-negative, by [[KL divergence]] properties).

## Reconstruction vs regularisation

Rewrite the ELBO by swapping the KL term:
$$\text{ELBO}(q) = \underbrace{\mathbb{E}_{z \sim q} [\log p(x|z)]}_{\text{reconstruction}} - \underbrace{\text{KL}(q(z|x) \| p(z))}_{\text{regularisation}}$$

- **Reconstruction loss**: We want the likelihood to be high; the model should explain $x$ well given samples from $q(z|x)$.
- **KL regulariser**: We want $q(z|x)$ to stay close to the prior $p(z)$, so the variational approximation doesn't collapse to a delta function.

In a [[VAE]], sampling uses the [[Reparameterisation trick]]: if $q(z|x) = \mathcal{N}(\mu(x), \sigma^2(x))$, write $z = \mu(x) + \sigma(x) \cdot \epsilon$ where $\epsilon \sim \mathcal{N}(0, 1)$. This lets gradients flow through the sampling operation.

- [x] Understand why KL term prevents posterior collapse
- [ ] Work out the Gaussian KL closed form again (it's in [[KL divergence]] but derive it myself)

## Questions I still have

1. In [[Variational autoencoder loss]], does the reconstruction term always dominate early in training, pushing posterior collapse? And is there a β-annealing schedule that helps?

2. If we use reverse KL $\text{KL}(p(z|x) \| q(z|x))$ instead, we get a mode-seeking fit (from [[KL divergence]]). Has anyone tried that for VAEs? I think the issue is we still can't compute the true posterior...

3. The [[變分推斷 notes]] mention amortised inference, using a neural network encoder $q(z|x)$ instead of coordinate ascent updates. Is the ELBO exactly the same, or do we introduce some approximation there? I think it's the same, just optimised in a different way, but I should check Kingma and Welling.

4. In the robot gripper project with the learned world model, we're using something closer to a flow model than a VAE. How does the ELBO change if $q$ is a normalising flow? Does the reparameterisation still work?
