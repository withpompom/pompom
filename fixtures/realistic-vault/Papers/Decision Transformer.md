---
tags:
  - paper
  - research/robot-learning
authors: Chen et al.
year: 2021
venue: NeurIPS
read: 2024-08-18
---

## Idea

Treat RL as sequence modelling problem: given a trajectory history and a target return-to-go, predict the next action. Cast everything as conditioning on cumulative reward $R_t = \sum_{t'=t}^T r_{t'}$, so you train a transformer decoder to output $a_t | s_1, a_1, R_1, \ldots, s_t, R_t$. 本质上就是把 return-to-go 当作 prompt，很 elegant。

跟 [[Gato]] 的思路有点像，把所有东西都塞进 transformer，但这里更 focused。用的还是标准 [[Attention Is All You Need]] 的架构，attention heads 和 scaling，没什么新花样。

Good intuition though: if你告诉 model 我想要 return 500，它应该学会怎样的 action trajectories 能达到。In-context RL，sort of。

## Results

D4RL benchmark上表现还可以，跟 SAC 和其他 offline RL 方法差不多。在 medium-expert 的数据集上比较好用，because the model sees 不同 return 的 examples。

但他们报的数字我没全记住。关键是 generalization：可以 in-context 地调整 return scale，不用重新训练。这比较 nice。

## 我的疑问

两个大问题。第一，trajectory stitching：如果你的数据里没有连接 low-return 和 high-return segments 的例子呢？model 怎样组装全新的 action sequence？他们的实验可能隐藏了这个问题。

第二，稀疏奖励 situations。这个方法 heavily dependent on return signal，但如果奖励只在 episode end 给一个 binary signal，那 return-to-go 就变成 constant 或 binary，你失去了 shaping signal。没看到他们有真正的稀疏奖励 benchmark。

也想知道 sample efficiency 跟 online RL 相比怎样。

## Related

[[Diffusion Policy|diffusion Policy]] 的 multimodal action 做法可能比 point estimates 更稳健。能不能结合？return-conditioned diffusion？

也有其他 sequence model RL papers，但这篇比较 clean 的 formulation。
