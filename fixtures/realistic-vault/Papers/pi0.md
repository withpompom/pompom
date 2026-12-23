---
id: a3zww7d05z
tags:
  - paper
  - research/robot-learning
authors: Black et al.
year: 2024
venue: arXiv
read: 2024-12-03
---

# pi0

## Summary

Physical Intelligence 的 pi0 是目前最有说服力的 VLA (vision-language-action model)，12B 参数，在机械臂操作上的 performance 相当惊人。核心创新是 action head 用了 [[Flow matching]]，替代了扩散模型的典型 noise prediction。他们在很多机器人上做了 cross-embodiment pretraining，从 [[Open X-Embodiment]] 的数据池子里混合训练，然后在 laundry folding 这种复杂任务上演示了很强的 generalization。

比起 [[OpenVLA#Training data]] 的轻量级方案和 [[Octo]] 的 diffusion 架构，pi0 更激进一些。他们没有开源，但论文细节够，足以理解核心思路。

## Architecture

Model 本质上是 Llama-based encoder-decoder，但关键改进在后端。

Language backbone 用的是修改过的 Llama，frozen 住语言部分，只训练 vision encoder (DINO v2) 和新的 action head。Vision tokens 和 text tokens 交织输入，让模型看到图像+任务描述，然后生成 action。

Action head 才是 magic：[[Flow matching]] 而不是 score-based diffusion。他们学习一个 velocity field v_t(x_t, t)，把 action 从 Gaussian noise 流到真实分布。相比 DDPM 那种 score matching，flow matching 收敛更快，采样步数少得多。论文里他们用 8 步采样就够了。

| Aspect | pi0 | OpenVLA | Octo |
|--------|-----|---------|------|
| Backbone | Llama-based | Llama 2 + Prismatic | Diffusion base |
| Action head | Flow matching | MLP regressor | Diffusion |
| Pretraining scale | 多机器人 | 主要 sim | Open X mix |
| Parameters | 12B | 7B | ~1B |
| Open source | 否 | 是 | 是 |

Action 空间用的是 normalized EEF (end-effector) pose 加 gripper state，分开预测。他们对每个机器人学了一个 adapter layer，所以 cross-embodiment 训练可行。

## 数据 and training recipe

Pretraining data 来自 22 个不同机器人，他们称之 pi-Data。包括 Google 自己的机器人演示、Open X-Embodiment 的数据、还有一些从 video prediction models 合成的轨迹。总共数十万条演示。

- [x] 读完 pi0 论文的数据章节
- [ ] 弄清楚他们 adapter layers 的具体实现

Training recipe 是 two-stage：
1. 先在 pi-Data 上 pretraining，学通用的 world model 和 action 分布
2. 再在具体任务 (比如 folding) 上 fine-tune，这时候用 LoRA 来降低计算成本

他们用了 robot-specific normalizers 来处理不同机器人的动作范围差异。这个设计比 [[Octo]] 的通用 normalization 聪明些，因为 Octo 有时会在机器人特殊性上吃亏。

Loss function 用的是 flow matching 的 standard objective，plus supervised action loss。没看到特别的 regularization，这可能是他们能 scale 这么大的原因。

## What I liked

首先，flow matching 作为 action head 的选择很聪明。我以前对 [[Flow matching]] 的直觉不太清楚，但他们这个应用把好处展现得很明白：采样快，质量好，而且 velocity field 的学习比 score matching 更稳定。我需要花时间真正理解这个数学。

其次，laundry folding 的演示非常令人信服。这不是简单的 pick-and-place；requires sequential reasoning, 对 deformable objects 的理解，还要 replanning。机器人在没见过的 fold 方式和 fabric 类型上都泛化得很好。这说明他们的 language conditioning 确实让模型学到了东西。

Third, adapter layer 的 cross-embodiment design 很实用。不是所有 VLA 都能这样 mix training，他们搞定了。

一个更微妙的点：他们很聪明地利用了 visual 和 language 的 redundancy。给定一个 image，语言描述 "fold this towel lengthwise" 提供了必要的 disambiguation，而不需要额外的 sensor。这对真实场景很重要。

## Doubts

首先，reproducibility。他们没开源，数据也没完全公开。pi-Data 的细节很模糊，特别是合成数据有多少，怎么生成的。我们很难复现这个结果或者改进。

其次，我不完全信服 flow matching 在这个 scale 上一定比 diffusion 更优。他们的采样时间对比可能对自己有利的设置。如果我们真的要用这个架构，需要自己 benchmark。

还有，adapter layers 对不同机器人 morphology 有多 robust？論文展示的例子都是相对 similar 的机械臂 (UR, etc.)。如果你加入一个完全不同的 gripper，或者是四足机器人，会怎样？我们 soft gripper 可能是个有趣的测试。

> [!warning]
> 论文里关于 generalization 的数据主要来自 in-distribution 的任务变体。真正的 out-of-distribution 泛化还不清楚。

另一个问题：fine-tuning data requirement 是多少？他们说 LoRA fine-tuning 很快，但没说最少要多少演示。对我们来说，如果要微调到 soft gripper 的动作，这很关键。

## 对我们 gripper 的意义

直接的启示：如果我们想让 soft gripper 的 manipulation 更聪明，pi0 的 architecture 是个很好的参考。不需要从零训练 12B 参数的模型，但 flow matching action head 的概念可以偷过来。

We should think about:
- [ ] 能否在 [[Open X-Embodiment]] 的框架下贡献我们的 gripper 数据？这样 pretraining 可以从一开始就见过我们的 morphology
- [ ] Fine-tuning on a soft gripper 需要多少演示数据？这直接影响收集成本
- [ ] Adapter layer 对 soft gripper 的特殊性 (compliant action，force feedback) 是否足够？可能需要定制

长期来看，pi0 表明了 scale 和 cross-embodiment learning 的力量。我们的 gripper work 不应该是孤立的任务特定系统；应该想办法接入这种大模型的 pretraining 生态。[[Octo]] 对我们来说更容易上手，but pi0 的方向更有未来。

和 Priya 讨论一下 soft gripper 的数据收集策略。如果我们要向 Open X 贡献，需要早点规范化我们的 recording format。
