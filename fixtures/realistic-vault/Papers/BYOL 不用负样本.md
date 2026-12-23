---
tags:
  - paper
  - research/world-models
authors: Grill et al.
year: 2020
venue: NeurIPS
read: 2023-11-09
---

# BYOL 不用负样本

## 核心想法

BYOL (Bootstrap Your Own Latent) 做了个很 crazy 的事: 不需要 negative pairs，就能学到有用的 representation。对比 [[SimCLR]] 那种需要 4096 的 batch size，BYOL 用两个 network ,  online encoder 和 target encoder（用 EMA 更新），plus 一个 predictor head。

Flow 是这样: 给一张图的两个 augmented views，online network 预测 target network 的输出。没有 negatives，没有 contrastive loss。就是 MSE loss 直接预测 target 的 representation。

关键是 predictor 和 EMA。Online network 有 predictor 但 target network 没有。Target 用 EMA 更新（momentum 很大，比如 tau=0.999），所以动得很慢。这样设计使得 online 网络要不断追赶 target，但 target 本身也在学，所以不会完全 collapse 到一个常数。

## Why no collapse

这是最 counterintuitive 的部分。没有 negative samples，为什么不会 collapse 到 trivial solution?

几个假说:
- Predictor 的存在很关键。如果直接预测 target，会快速 collapse。But predictor 引入了 information bottleneck，maybe 迫使学习更有结构的表征。
- EMA 的 lag。Target encoder 更新慢，所以 online 不能立刻作弊。有点像给了 online 一个 moving target，需要真的学东西才能追上。
- 可能还有 stop-gradient 的作用（在某些 implementation 里有）。

但老实说，我还是不完全信。数学上没有特别 rigorous 的保证，为什么不 collapse。

## 我的怀疑

1. 是不是 BYOL 实际上 implicitly 学到了某种 negative 信息？比如通过 augmentation 的多样性，或者 batch 内其他样本的影响？

2. Predictor 到底学到了什么？为什么一个 MLP 就能防止 collapse？感觉有点像"因为我们没想到，所以它就工作了"。

3. [[I-JEPA]] 也是 predictor-based，也不用 negatives，方向很像。[[DINOv2]] 用了 centroid 正则化来防止 collapse，更 explicit。BYOL 的方案比较魔幻。

想找个时间好好 ablate 这个。要不要试试去掉 predictor? 或者改 tau 的值？Tom 之前在 tactile 任务上用 [[DINOv2]] 的 frozen features，也许可以比较一下这些方法在我们的 gripper dataset 上的表现。
