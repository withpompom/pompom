## 基本思想

Monte Carlo estimation 就是用 samples 来近似期望。如果要算 $\mathbb{E}_{p(x)}[f(x)]$，采样 $N$ 个样本然后取平均：

$$\hat{\mu} = \frac{1}{N}\sum_{i=1}^{N} f(x_i), \quad x_i \sim p(x)$$

误差会按 $1/\sqrt{N}$ 衰减，这是标准差。means 要 100 倍样本才能降 10 倍误差，so not great 但总比没有好。关键是这个率数与维度无关，high-dimensional problems 也能用。

## Importance sampling

但如果直接从 $p(x)$ 采样很难呢？改成从另一个分布 $q(x)$ 采样（proposal），然后加权重：

$$\mathbb{E}_{p(x)}[f(x)] = \mathbb{E}_{q(x)}\left[f(x)\frac{p(x)}{q(x)}\right]$$

权重就是 $w(x) = p(x)/q(x)$。这样可以用任何方便的 proposal。比如在 CEM 规划里，我们从高斯采样然后加上目标函数的权重来 focus 到好的轨迹。[[CEM planner settings]] 记录了什么时候有效。

但要小心，和 [[Reparameterisation trick]] 不一样，importance sampling 直接从 samples 算梯度的话方差会很大，因为权重本身有随机性。

## 方差问题

当 $q(x)$ 和 $p(x)$ 差很远的时候，权重会很极端。有的样本权重接近 0，有的巨大。这样估计的方差爆炸。

实际例子：如果 proposal 在 tail 的地方，$p(x)/q(x)$ 会很小，大部分样本浪费了。反过来如果 proposal 比 $p$ 更 concentrated，某些样本的权重会无穷大，你需要好几千倍样本来稳定估计。

$$\text{Var}_q\left[f(x)w(x)\right] = \mathbb{E}_q[f(x)^2 w(x)^2] - (\mathbb{E}_q[f(x)w(x)])^2$$

第一项如果权重爆炸就会很大。所以 proposal 要 match target 才行，至少在 support 有重叠。这也是为什么 iterative methods 像 CEM 会反复更新 proposal--each round 你用加权样本拟合新的 $q$，逐步靠近 $p$。

#maths/probability
