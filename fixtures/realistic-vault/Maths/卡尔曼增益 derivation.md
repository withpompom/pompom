## 目标

想推导 Kalman gain 的标准形式。The problem: 给定 measurement $z_k$，我要更新 state estimate $\hat{x}_{k|k}$。从 prior $p(x_k | z_{1:k-1})$ 开始，这是 predict step 的输出。

假设：
- 系统是 linear: $x_k = A x_{k-1} + w_k$，$z_k = H x_k + v_k$
- 噪声都是 Gaussian: $w_k \sim N(0, Q)$，$v_k \sim N(0, R)$
- 一切都 independent

posterior 应该是 Gaussian，所以我需要找到它的 mean 和 covariance。最小二乘的思路：在所有可能的 $\hat{x}_{k|k}$ 中选择让 posterior covariance 最小的那个。更准确地说，minimize the trace of the posterior covariance matrix（这样 mean squared error 就最小）。

这个推导有个很好的几何直觉在 [[Kalman filter#1D worked example]] 里面解释过：gain 是 uncertainty 的比率。但现在要 derive 出矩阵形式。

#maths #maths/probability

## Minimise the trace

设 prior mean 是 $\bar{x} = \hat{x}_{k|k-1}$，prior covariance 是 $\bar{P} = P_{k|k-1}$。我们假设 update 形式是 linear combination：

$$\hat{x}_{k|k} = \bar{x} + K (z_k - H \bar{x})$$

其中 $K$ 就是我们要找的 gain matrix。这叫 innovation form。$z_k - H \bar{x}$ 是 innovation 或 residual。

定义 error 为 $e = x_k - \hat{x}_{k|k}$。然后：

$$e = (x_k - \bar{x}) - K(z_k - H \bar{x})$$

展开 $z_k = H x_k + v_k$：

$$e = (x_k - \bar{x}) - K(H x_k + v_k - H \bar{x})$$
$$= (x_k - \bar{x}) - K H (x_k - \bar{x}) - K v_k$$
$$= (I - KH)(x_k - \bar{x}) - K v_k$$

设 $\tilde{x} = x_k - \bar{x}$ 是 prior error。posterior covariance 就是：

$$P_{k|k} = E[e e^T] = (I - KH) \bar{P} (I - KH)^T + K R K^T$$

假设 prior error 和 measurement noise independent。我们要 minimize $\text{tr}(P_{k|k})$。

> [!note]
> 为什么是 trace？因为 $\text{tr}(P)$ 是所有 variance 的和，也就是 mean squared error 的和。对 Gaussian 来说这也对应 log det，但在这里直接用 trace 更方便。

## 求导

展开 trace：

$$J = \text{tr}[(I - KH) \bar{P} (I - KH)^T] + \text{tr}[K R K^T]$$

第一项：
$$\text{tr}[(I - KH) \bar{P} (I - KH)^T] = \text{tr}[\bar{P}] - 2 \text{tr}[KH\bar{P}] + \text{tr}[KH\bar{P}H^TK^T]$$

第二项：
$$\text{tr}[K R K^T]$$

对 $K$ 求导。用这些规则：$\frac{\partial}{\partial K} \text{tr}[A K B] = A^T B^T$，$\frac{\partial}{\partial K} \text{tr}[K C K^T] = 2 K C$（when $C$ symmetric）。

$$\frac{\partial J}{\partial K} = -2 H^T \bar{P}^T + 2 K H \bar{P} H^T + 2 K R$$

令其为零：

$$2 H^T \bar{P} = 2 K (H \bar{P} H^T + R)$$

所以：

$$K = H^T \bar{P} (H \bar{P} H^T + R)^{-1}$$

等等，这不对。Let me redo this more carefully。

Actually 用 [[Gaussian conditioning]] 的方式更清楚：两个 Gaussian 的联合分布，conditioning 那个给出 Kalman update。通过 Schur complement 可以直接得到 posterior covariance 和 conditional mean 的形式。那里已经算过：

$$K = P_{k|k-1} H^T (H P_{k|k-1} H^T + R)^{-1}$$

我这里简化记号，$P = P_{k|k-1}$。

从 trace 最小化来验证：用 [[Gradient of log det]] 的技巧也可以得到同样的形式。

## 最终公式

标准 Kalman gain：

$$K = P H^T (H P H^T + R)^{-1}$$

这里：
- $P$ 是 predict step 输出的 prior covariance（or $P_{k|k-1}$）
- $H$ 是 measurement matrix
- $R$ 是 measurement noise covariance
- $K$ 是 gain matrix，shape $(n_x, n_z)$

然后 posterior mean：

$$\hat{x} = \hat{x}^{-} + K(z - H\hat{x}^{-})$$

posterior covariance（Joseph form, 数值稳定）：

$$P = (I - KH) P$$

或者简洁的形式：

$$P = P - K H P$$

- [ ] verify 这个形式在 toy example 里面
- [x] 整理公式

## 检查一下

Sanity checks:

1. **Dimensions**: $K$ 应该是 $(n_x \times n_z)$。$P$ 是 $(n_x \times n_x)$，$H$ 是 $(n_z \times n_x)$，所以 $P H^T$ 是 $(n_x \times n_z)$，$(H P H^T + R)$ 是 $(n_z \times n_z)$，inverse 还是 $(n_z \times n_z)$，乘起来就是 $(n_x \times n_z)$。对。

2. **信息论直觉**：$H P H^T$ 是 measurement space 里的 prior uncertainty，$R$ 是 measurement noise。如果 $R \to 0$（我们很相信 measurement），$(H P H^T + R) \to H P H^T$，$K \to H^T (H P H^T)^{-1}$ 变很大，我们会更信任 measurement。反过来如果 $R$ 很大，$K$ 变小。对。

3. **一维情况**：$n_x = n_z = 1$，$P, R$ 都是标量，那么 $K = P / (P + R)$。这就是 1D Kalman 的直观形式，prior uncertainty 比上总 uncertainty。见 [[Kalman filter#1D worked example]]。

4. **极端**：如果 prior covariance $P = 0$（我们对 prior 完全确定），那么 $K = 0$，posterior 就是 prior，不受 measurement 影响。好。
