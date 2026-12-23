---
tags:
  - maths
  - maths/linear-algebra
---

# Cholesky and sampling

## Idea

To sample from a multivariate Gaussian $\mathcal{N}(\mu, \Sigma)$, generate a vector of standard normals $\mathbf{z} \sim \mathcal{N}(0, I)$ and then transform it:

$$\mathbf{x} = \mu + L \mathbf{z}$$

where $L$ is the Cholesky factor of $\Sigma$, i.e., $\Sigma = L L^T$.

The key insight is that if $\mathbf{z}$ has covariance $I$, then $L \mathbf{z}$ has covariance $L I L^T = \Sigma$. This is much more stable numerically than directly sampling from the spectral decomposition, and it's the foundation of the [[Reparameterisation trick#Score function alternative]]: writing the sample this way means gradients flow through the deterministic transformation, not through the randomness itself.

Related: when conditioning a joint Gaussian, the conditional covariance involves a Schur complement (see [[Gaussian conditioning]]), which also benefits from Cholesky factorisation.

## Code

```python
import numpy as np

def sample_mvn(mu, sigma, n_samples=1):
    """Sample from N(mu, sigma) using Cholesky."""
    L = np.linalg.cholesky(sigma)  # lower triangular
    z = np.random.randn(sigma.shape[0], n_samples)
    return mu[:, None] + L @ z
```

Watch for [[numpy broadcasting gotchas]]: `mu` should be shape `(d, 1)` or explicitly reshaped, otherwise silent broadcasting creates bugs. Better to write `mu[:, None]` or assert the shape upfront.

## When it breaks

Cholesky requires the matrix to be positive definite. Covariance matrices are only positive semi-definite (PSD) in general, they can be singular if the data lies in a lower-dimensional subspace.

If $\Sigma$ is PSD but not strictly PD (e.g., rank-deficient), `np.linalg.cholesky()` will raise `LinAlgError`. In practice this means the random variables are linearly dependent, which is fine conceptually but breaks the algorithm.

Workarounds: use `np.linalg.cholesky(sigma + 1e-6 * np.eye(d))` (Tikhonov regularisation, common but hacky), or switch to eigendecomposition or SVD. If the rank deficiency is intentional (e.g., you're working on a manifold), SVD is cleaner: find $U, S$ from the decomposition and sample $\mu + U \sqrt{S} \mathbf{z}$.

See also: [[Positive definite matrices]]
