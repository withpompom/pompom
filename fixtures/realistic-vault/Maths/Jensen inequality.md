---
id: ztzjd9bb60
---

For convex $f$: $f(\mathbb{E}[X]) \leq \mathbb{E}[f(X)]$. Flipped for concave functions.

The key one: $\log$ is concave, so

$$\mathbb{E}[\log X] \geq \log \mathbb{E}[X]$$

This is what drives the [[ELBO]] derivation - you get the lower bound on $\log p(x)$ by applying Jensen to the log of an expectation.

#maths #maths/probability
