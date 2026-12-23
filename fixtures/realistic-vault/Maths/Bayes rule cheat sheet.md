---
id: wreap9xhkn
tags:
  - maths/probability
---

posterior $\propto$ likelihood $\times$ prior. That's it. Rearranged:

$$P(\theta|D) = \frac{P(D|\theta)P(\theta)}{P(D)}$$

Odds form cleaner for comparing hypotheses: $\frac{P(H_1|D)}{P(H_2|D)} = \frac{P(D|H_1)}{P(D|H_2)} \times \frac{P(H_1)}{P(H_2)}$

Evidence integral for continuous $\theta$: $P(D) = \int P(D|\theta)P(\theta) d\theta$

See [[Bayes 公式 and 先验]] for why the prior choice matters when data is sparse.
