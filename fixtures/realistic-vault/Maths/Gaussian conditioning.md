---
id: f3fy470wyf
tags:
  - maths
  - maths/probability
---

## Joint Gaussian

A joint Gaussian distribution over two sets of variables $\mathbf{x}$ and $\mathbf{y}$ can be written as:

$$\begin{pmatrix} \mathbf{x} \\ \mathbf{y} \end{pmatrix} \sim \mathcal{N}\left( \begin{pmatrix} \boldsymbol{\mu}_x \\ \boldsymbol{\mu}_y \end{pmatrix}, \begin{pmatrix} \Sigma_{xx} & \Sigma_{xy} \\ \Sigma_{yx} & \Sigma_{yy} \end{pmatrix} \right)$$

where $\Sigma_{yx} = \Sigma_{xy}^T$ by symmetry. The covariance matrix must be positive semi-definite.

The key fact: conditioning a joint Gaussian on observations of one variable gives another Gaussian. This closure property is what makes the Kalman filter work in the first place (see [[高斯分布的性质]]).

We want to find $p(\mathbf{x} | \mathbf{y})$. This should be Gaussian with some mean $\boldsymbol{\mu}_{x|y}$ and covariance $\Sigma_{x|y}$.

## Schur complement

The trick is to use the Schur complement. Rewrite the joint covariance by factorising it:

$$\begin{pmatrix} \Sigma_{xx} & \Sigma_{xy} \\ \Sigma_{yx} & \Sigma_{yy} \end{pmatrix} = \begin{pmatrix} I & \Sigma_{xy} \Sigma_{yy}^{-1} \\ 0 & I \end{pmatrix} \begin{pmatrix} \Sigma_{xx} - \Sigma_{xy} \Sigma_{yy}^{-1} \Sigma_{yx} & 0 \\ 0 & \Sigma_{yy} \end{pmatrix} \begin{pmatrix} I & 0 \\ \Sigma_{yy}^{-1} \Sigma_{yx} & I \end{pmatrix}$$

The quantity $\Sigma_{xx} - \Sigma_{xy} \Sigma_{yy}^{-1} \Sigma_{yx}$ is the **Schur complement** of $\Sigma_{yy}$ in the joint matrix. This is always PSD when the joint covariance is PSD.

Similarly for the mean, we can write:

$$\begin{pmatrix} \boldsymbol{\mu}_x \\ \boldsymbol{\mu}_y \end{pmatrix} = \begin{pmatrix} \boldsymbol{\mu}_x - \Sigma_{xy} \Sigma_{yy}^{-1} \boldsymbol{\mu}_y \\ 0 \end{pmatrix} + \begin{pmatrix} \Sigma_{xy} \Sigma_{yy}^{-1} \\ I \end{pmatrix} \mathbf{y}$$

So the joint can be decomposed as: $\mathbf{y}$ has its marginal distribution, and $\mathbf{x}$ depends linearly on $\mathbf{y}$ plus noise.

## Conditional mean and covariance

From the factorisation above, the conditional distribution is:

$$\boldsymbol{\mu}_{x|y} = \boldsymbol{\mu}_x + \Sigma_{xy} \Sigma_{yy}^{-1} (\mathbf{y} - \boldsymbol{\mu}_y)$$

$$\Sigma_{x|y} = \Sigma_{xx} - \Sigma_{xy} \Sigma_{yy}^{-1} \Sigma_{yx}$$

The conditional covariance does not depend on the observed value $\mathbf{y}$, only on the structure of the joint. The mean adjusts linearly based on how far $\mathbf{y}$ is from its prior mean.

The gain matrix $\Sigma_{xy} \Sigma_{yy}^{-1}$ encodes the relationship: it's large when $x$ and $y$ are highly correlated and $y$ has low uncertainty. This is exactly the intuition behind the Kalman gain in [[Kalman filter#Update step]].

> [!tip]
> Remember: the conditional covariance shrinks compared to the prior $\Sigma_{xx}$. The reduction is the Schur complement term, which vanishes only if $\Sigma_{xy} = 0$ (independence). Observing $\mathbf{y}$ always reduces uncertainty about $\mathbf{x}$ in a joint Gaussian.

## Check with 1D

Simplest case: $x$ and $y$ both scalar.

$$\text{Cov} = \begin{pmatrix} \sigma_x^2 & \rho \sigma_x \sigma_y \\ \rho \sigma_x \sigma_y & \sigma_y^2 \end{pmatrix}$$

where $\rho$ is the correlation coefficient, $|\rho| \le 1$.

Then:
- Gain: $K = \rho \sigma_x / \sigma_y$
- Conditional variance: $\sigma_{x|y}^2 = \sigma_x^2 (1 - \rho^2)$
- Conditional mean: $\mu_{x|y} = \mu_x + K(y - \mu_y)$

If $\rho = 0$, gain is zero and variance doesn't shrink: $y$ tells us nothing. If $\rho = \pm 1$, variance goes to zero and we predict $x$ perfectly from $y$. This makes sense.

## Link to the Kalman filter

The Kalman filter update step is exactly this conditioning operation applied to the state $\mathbf{x}_t$ and the measurement $\mathbf{z}_t$. The predict phase gives you a joint Gaussian over state and measurement; the update phase conditions on the observed measurement using these formulas.

Setting $\mathbf{x} = \mathbf{x}_t$, $\mathbf{y} = \mathbf{z}_t$, $\Sigma_{yy} = \mathbf{R}$ (measurement noise), and $\Sigma_{xy} = \mathbf{P}_t \mathbf{H}^T$ (prior state-measurement covariance from the motion model), you get the [[Kalman filter#Update step]] equations directly.

This is why the Kalman filter is optimal for linear Gaussian systems: it's just recursively applying the exact conditional distribution formula. No approximation needed.

See also: [[Positive definite matrices]]
