---
id: j71c5m30fc
tags:
  - maths/probability
---

## Definitions

Mutual information $I(X;Y)$ measures how much knowing $Y$ tells you about $X$. Formally, it's the KL divergence between the joint distribution and the product of marginals:

$$I(X;Y) = \text{KL}(p(x,y) \| p(x)p(y))$$

This is symmetric in $X$ and $Y$. It's always non-negative (by Jensen's inequality, as with [[KL divergence#Forward vs reverse]]), and zero iff $X$ and $Y$ are independent.

You can also write it as the reduction in entropy:

$$I(X;Y) = H(X) - H(X|Y)$$

Knowing $Y$ reduces the uncertainty in $X$ by exactly this amount. Equivalently:

$$I(X;Y) = H(Y) - H(Y|X) = H(X) + H(Y) - H(X,Y)$$

All three forms are equivalent; I tend to think of the first one (entropy reduction) for intuition.

## Equivalent forms

You can also express it as expected KL divergence over samples:

$$I(X;Y) = \mathbb{E}_{y \sim p(y)} \left[ \text{KL}(p(x|y) \| p(x)) \right]$$

This is useful: it says mutual information is the average divergence between your updated belief about $X$ (after seeing $Y$) and your prior. The opposite direction gives you the dual form with $x$ and $y$ swapped.

## Exploration bonus idea

For robot learning, you could use mutual information as an exploration bonus. After each action, measure $I(\text{state}; \text{model uncertainty})$ - how much the new observation reduces uncertainty in your world model's parameters. High MI means the observation was informative; low MI means you already expected it.

This is related to [[Information gain vs KL|information gain vs KL]]: if you treat model parameters as $\theta$ and observations as $y$, then expected information gain is exactly $\mathbb{E}[\text{KL}(p(\theta|y) \| p(\theta))]$, which is mutual information between $\theta$ and $y$ under the prior. So information-theoretic exploration and MI are the same thing, just different frames.
