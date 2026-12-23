---
id: y5j8gy40pm
---

[[KL divergence]] is asymmetric: $\text{KL}(p \parallel q)$ and $\text{KL}(q \parallel p)$ are not equal. The reason is in the log ratio - we weight by the true distribution $p$.

Example: if $p$ has support where $q = 0$, the divergence blows up. If $q$ has support where $p = 0$, we just ignore it. So forward KL $\text{KL}(p \parallel q)$ is mode-covering (won't leave high-probability regions of $p$ uncovered), while reverse KL is mode-seeking.

$$\text{KL}(p \parallel q) = \int p(x) \log \frac{p(x)}{q(x)} dx$$

This matters for fitting world models - we have to choose which direction. #maths/probability
