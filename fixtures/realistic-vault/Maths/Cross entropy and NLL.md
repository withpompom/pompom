---
id: p13mbkzxn6
---

Cross entropy $H(p, q) = H(p) + \text{KL}(p \| q)$ decomposes into the entropy of the true distribution plus the [[KL divergence]] from true to model. Minimising negative log likelihood on a dataset is just minimising KL to the empirical distribution, so we're fitting to match what we see. #maths/probability

$$H(p, q) = -\sum_x p(x) \log q(x)$$

The first term $H(p)$ is fixed (data is what it is), so only the KL part changes as we adjust $q$.
