---
id: x7j6c32c05
tags:
  - research/robot-learning
---

# RL 入门 notes

## 核心概念

最基本的想法: agent 采取 action $a$，environment 给出 reward $r$ 和新 state $s'$。目标是最大化累积奖励 $G_t = \sum_{k=0}^{\infty} \gamma^k r_{t+k}$，其中 $\gamma$ 是折扣因子 discount factor。

有两条主要路线。一条是学 value function $V(s)$ 或 $Q(s,a)$，估算从某个状态/动作能拿到多少奖励。另一条是直接学 policy $\pi(a|s)$，即给定状态下选哪个动作。两者 trade-off 各有利弊。

Advantage $A(s,a) = Q(s,a) - V(s)$ 很关键：它告诉你某个动作相对于平均有多好。这样可以减少 variance。具体细节和中文术语对照见 [[强化学习名词表]]。

## Policy gradient

这类方法直接优化 policy，不需要学完整的价值函数。核心更新规则:

$$\nabla J(\theta) \propto \mathbb{E}[A(s,a) \nabla_\theta \log \pi_\theta(a|s)]$$

意思就是: 用 advantage 加权 policy 的梯度，advantage 高的动作被强化，低的被弱化。很直观。

问题是容易 high variance，因为每次采样的 trajectory 噪声大。各种方法都在想办法减少方差。PPO 用 clipped objective 来保持稳定，详见 [[PPO reminder]]。A3C 用异步采样，TRPO 加信任区域约束... 都是这个思路的变体。

## 容易混的地方

on-policy vs off-policy: on-policy 要求拿来训练的数据必须是当前 policy 采样的 (比如 PG、A3C)。off-policy 可以用旧数据 (比如 Q-learning、SAC)。前者数据效率低但简单，后者复杂但能重用经验。

还有一个常见误解: policy gradient 和 value-based 不是非此即彼。actor-critic 两个都用，actor 是 policy，critic 学 value 来估 advantage。实际上现在大多数方法都是混合的。

有时候在推导的时候分不清楚什么时候求期望、什么时候抽样。记住: 理论上都是期望，但实现的时候用 batch 数据逼近。
