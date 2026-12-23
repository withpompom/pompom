## 为什么要近似

最根本的问题是 posterior 不可积。给定观测 $x$，我们想要 $p(z|x) = \frac{p(x|z)p(z)}{p(x)}$，但分母 $p(x) = \int p(x|z)p(z) dz$ 通常没有解析形式。如果模型够复杂, , 比如我们的gripper dynamics model，或者用neural network做的generative model, , 这个积分就完全不可行。

所以我们用变分推断：找一个可处理的分布 $q(z)$ 来近似真实的 $p(z|x)$。目标是最小化两者之间的差异，用 [[KL divergence]] 来衡量。最小化 $\text{KL}(q||p)$ 等价于最大化 [[ELBO]]，evidence lower bound。

这里有个关键点：能优化 ELBO 不代表能直接求解 $q$。ELBO 是

$$\mathcal{L}(q) = \mathbb{E}_{q(z)}[\log p(x,z)] - \mathbb{E}_{q(z)}[\log q(z)]$$

第一项是 joint log-likelihood under $q$，第二项是 entropy of $q$。但如果 $q$ 有很多参数（比如 unrestricted full-rank Gaussian over high-dimensional $z$），这还是太复杂了。

> [!note]
> 在推导时要记住：KL divergence 本身总是非负的。最小化 KL(q||p) 时，我们实际上在最大化 ELBO，两个操作是一样的东西。

## Mean-field 假设

Mean-field approximation 的想法很简单：假设潜变量之间独立，$q(z) = \prod_j q_j(z_j)$。这大大减少了参数数量。

对于高斯情况，假设 $z = (z_1, \ldots, z_K)$，我们让每个 $q_j(z_j) = \mathcal{N}(\mu_j, \sigma_j^2)$，各自独立。完全协方差矩阵本来需要 $O(K^2)$ 参数；mean-field 只需要 $2K$ 个。

代价是什么呢？Independence assumption 太强。真实的 posterior 通常不是独立的, , 当你观测到 $x$ 时，不同的潜变量会产生相关性。Mean-field 会倾向于 underestimate variance（因为它试图同时满足所有边际分布），因此经常得到 mode-seeking 的结果，集中在 posterior 的某个区域而不是分散在它上面。这和 [[KL divergence]] 中的 reverse KL 性质一致。

但这个折衷在很多情况下是值得的。计算变得可行，而且对于许多实际问题够好。

## Coordinate ascent

给定 mean-field 假设，我们可以用 coordinate ascent variational inference (CAVI)。逐个最优化每个 $q_j$，固定其他的。

推导很经典：固定 $q_{-j} = \prod_{k \neq j} q_k$，ELBO 关于 $q_j$ 的优化给出

$$q_j^*(z_j) \propto \exp\left(\mathbb{E}_{q_{-j}}[\log p(x,z)]\right)$$

This is the "coordinate ascent" update: 计算所有其他变量在各自 $q_k$ 下的期望，然后 $q_j$ 就变成那个条件分布的指数形式。

实践中：

- [x] For Gaussians: the mean is $\mathbb{E}_{q_{-j}}[\log p(x,z)]$ 对 $z_j$ 的偏导数；方差来自二阶项
- [ ] 需要写出我们 gripper model 的 CAVI updates（还没做）

这个方法收敛，但通常很慢。每次更新一个参数，循环到收敛。对于高维问题基本不可行。

## Amortised inference

VAE 里我们换个思路：不对每个数据点 $x$ 单独优化 $q(z|x)$，而是学一个编码网络 $q_\phi(z|x)$，用参数 $\phi$ 直接预测。

这是 amortisation（摊销）：推断的成本在训练时分摊开。给定训练好的编码器，对新的 $x$ 做推断只需要一个前向传播，不需要优化。

关键的技术是 [[Reparameterisation trick]]：$z = \mu_\phi(x) + \sigma_\phi(x) \odot \epsilon$，$\epsilon \sim \mathcal{N}(0, I)$。这样梯度可以通过采样流动，我们可以用 SGD 来训练。

代价是什么？编码器必须覆盖所有可能的 $x$。而且 amortised $q_\phi(z|x)$ 通常不如针对该 $x$ 优化的那么精确。但速度快得多，而且扩展性好。

CAVI 对小数据集、需要精确后验的问题较好；amortised inference 对大数据、在线学习、快速采样较好。

## 我的疑问

1. Mean-field 和 amortised 的组合呢？能不能用神经网络学一个 mean-field 编码器，输出独立高斯参数？这样会不会保留了 mean-field 的一些好处（比如解释性）同时获得 amortisation 的速度？我觉得这应该有人研究过。

2. 在 coordinate ascent 中，当 $p(x,z)$ 本身很复杂（比如涉及神经网络）时，$\mathbb{E}_{q_{-j}}[\log p(x,z)]$ 怎么算？好像需要数值积分或再做一轮采样近似？那不就回到了黑盒推断？

3. Posterior sharpness。Mean-field 会 underestimate variance，那用 amortised full-rank Gaussian 会好吗？还是说 amortised 本身的近似误差已经支配了？

最后提醒自己：这些都是在 $q$ 给定函数形式的情况下。Hierarchical variational models 和 normalising flows 是另一条路。

#maths #maths/probability
