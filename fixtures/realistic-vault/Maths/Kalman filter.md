---
id: n2bnzta3e1
tags:
  - maths
  - maths/probability
---

## Model

The Kalman filter estimates the state of a linear dynamical system given noisy measurements. We assume:

State evolves as: $x_{t+1} = F x_t + w_t$, where $w_t \sim \mathcal{N}(0, Q)$ is process noise.

Measurement is: $z_t = H x_t + v_t$, where $v_t \sim \mathcal{N}(0, R)$ is measurement noise.

Both $F$ and $H$ are known linear matrices. The initial state $x_0$ is unknown but drawn from $\mathcal{N}(\mu_0, P_0)$. All noise is independent and Gaussian.

The filter maintains a posterior belief over $x_t$ as a Gaussian: mean $\hat{x}_t$ and covariance $P_t$. At each step we predict forward using the dynamics, then correct using the new measurement.

## Predict step

Before we see measurement $z_t$, we advance the state using the dynamics model.

$$\hat{x}_t^- = F \hat{x}_{t-1}$$

$$P_t^- = F P_{t-1} F^T + Q$$

The minus superscript denotes the prior. The state mean moves deterministically; the covariance grows because of process noise $Q$ and because our prediction uncertainty $P_{t-1}$ gets stretched through $F$.

## Update step

Now we observe $z_t$ and sharpen our belief. The update is the heart of the filter.

$$K_t = P_t^- H^T (H P_t^- H^T + R)^{-1}$$

$$\hat{x}_t = \hat{x}_t^- + K_t (z_t - H \hat{x}_t^-)$$

$$P_t = (I - K_t H) P_t^-$$

Here $K_t$ is the Kalman gain. The innovation $z_t - H \hat{x}_t^-$ is how much the measurement disagrees with our prediction. We scale it by $K_t$ and add it to the prior mean. The posterior covariance shrinks; the more informative the measurement (small $R$), the more we shrink.

This update step is a special case of [[Gaussian conditioning]]: we are conditioning a joint Gaussian over $(x_t, z_t)$ on the observed value $z_t$. The derivation of $K$ by minimising the posterior covariance trace is in [[卡尔曼增益 derivation]].

## 1D worked example

Say we have a constant-velocity model on a 1D position, but the velocity is unknown. Let $x_t = [p_t, v_t]^T$ be position and velocity.

$$F = \begin{pmatrix} 1 & \Delta t \\ 0 & 1 \end{pmatrix}, \quad Q = \begin{pmatrix} 0 & 0 \\ 0 & 0.01 \end{pmatrix}$$

We measure only position: $H = [1, 0]$, $R = 0.04$ (measurement noise variance).

Start with $\hat{x}_0 = [0, 0]^T$ and $P_0 = \text{diag}(1, 1)$. Let $\Delta t = 1$ and simulate with true trajectory: $p_{\text{true}} = [0, 1, 1.9, 2.8]^T$ at $t = 0, 1, 2, 3$.

| $t$ | Measurement | Predict $\hat{x}^-$ | Predict $P^-_{11}$ | Gain $K$ | Update $\hat{x}$ | Update $P_{11}$ |
|-----|-------------|------------------|-------------------|----------|-----------------|-----------------|
| 0   | 0.05        | ,                 | ,                  | ,         | [0.05, 0]       | [0.038, ?]      |
| 1   | 0.95        | [0.05, 0]        | 1.038             | 0.96     | [0.95, 0.90]    | 0.039           |
| 2   | 1.92        | [1.85, 0.90]     | 1.039             | 0.96     | [1.92, 0.90]    | 0.039           |
| 3   | 2.88        | [2.82, 0.90]     | 1.039             | 0.96     | [2.88, 0.90]    | 0.039           |

After the first step, the filter converges to a steady-state gain $K \approx 0.96$ and steady covariance. The estimate of velocity stabilises around 0.90 (close to the true 1.0, given noisy data). The filter is reacting mostly to the measurement because $K$ is high.

## Intuition for K

The Kalman gain $K_t = P_t^- H^T (H P_t^- H^T + R)^{-1}$ can be understood as a ratio of uncertainties.

The denominator $H P_t^- H^T + R$ is the predicted measurement uncertainty: covariance of the innovation.
The numerator $P_t^- H^T$ is the coupling between state and measurement.
In the scalar case, $K = P^- / (P^- + R)$, which is our state uncertainty divided by total uncertainty.

If $R \to 0$ (perfect measurements), $K \to I$ and we trust the data completely. If $Q$ is large (high process noise), $P^-$ grows and $K \to I$ as well. If $R$ is huge (terrible measurements), $K \to 0$ and we barely update.

This ratio is optimal in the sense that it minimizes the trace of the posterior covariance. That derivation is technical, see [[卡尔曼增益 derivation]] for the full working.

> [!tip]
> For nonlinear systems, the [[Extended Kalman filter linearisation]] replaces $F$ and $H$ with Jacobians around the current estimate. It works well for mild nonlinearity but fails badly when orientations or angles are involved, since they wrap around.

## Positive definite matrices

All covariance matrices $P_t$, $Q$, $R$ must be positive semi-definite. For the filter to not explode or produce nonsense, we need $P_t \succ 0$ throughout. Check this by verifying [[Positive definite matrices]]: all eigenvalues are strictly positive, or run a Cholesky decomposition and it should not fail.

A common bug: if you tune $Q$ or $R$ to tiny values, the inversion $(H P^- H^T + R)^{-1}$ becomes ill-conditioned.

## Limits

The Kalman filter assumes linearity and Gaussianity. In practice:

- **Nonlinearity**: Use the [[Extended Kalman filter linearisation]] or a particle-based method like [[Particle filter]], which is slower but makes no linearity assumption.
- **Non-Gaussian noise**: Real sensors like the pressure transducer in [[Noise in pressure readings]] have outliers and bias. The filter will smooth over them but can drift.
- **Unknown noise covariances**: Tuning $Q$ and $R$ by hand is tedious. Adaptive filters and expectation-maximisation exist but add complexity.

Despite these limits, the Kalman filter remains the standard for linear Gaussian problems and a good baseline for everything else.
