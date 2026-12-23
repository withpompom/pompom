---
id: sxy1bjs978
tags:
  - todo
  - research/world-models
status: active
project: World models
---

## Must have

最基本的就是 contact-aware 的 auxiliary loss ablation. 这个直接影响整个论文的核心claim，所以必须得跑. Priya 已经在做这个，大概还要3天GPU时间. 然后 soft gripper 的 real-world validation - 至少要5个picking tasks在真的gripper上面，用不同的物体. Tom 负责这块，他说要再采集一周的数据，然后训练模型也要2天.

Rollout error across 10 timesteps 也得有，这个用来show 我们的世界模型是不是真的学到了东西. Wei 在做，大概1天就可以. Trajectory prediction accuracy on held-out test set - 这个是baseline comparison的一部分，必须有，而且要确保和之前的方法公平比较.

- [x] Contact loss ablation (Priya) - expected 3 GPU days
- [ ] Real gripper validation 5 tasks (Tom) - 2 GPU days + data collection
- [ ] Rollout error curve (Wei) - 1 GPU day
- [x] Trajectory prediction accuracy (Marta helping with inference)

还有个很关键的是，要确保 [[Paper 2 outline]] 里面说的所有实验都覆盖了. 看一遍outline，特别是planning success metric的定义 - 上次Okafor说我们的定义太宽松了.

## Nice to have

如果还有GPU时间的话，想做一个 learned manipulation primitives 的分析. 不是特别关键，但能给论文加点亮点. 估计3天GPU时间. 另外一个是可视化 latent space 的结构，用t-SNE或者UMAP看看model学到的representation有没有意义. Daniel建议过这个，觉得能帮助理解model的内部工作，但这个更多是为了写supplementary material.

Policy learning 的下游任务实验 - 用我们训练好的世界模型去做RL planning，然后和从零开始训练的baseline比较. 这个很酷但时间可能不够. 估计2天GPU + 很多代码调试时间.

还可以加一个 failure case analysis，看什么时候model会fail. 这个对论文的诚实度有帮助，但也不是hard requirement.

| Experiment | GPU days | Priority | Owner |
|---|---|---|---|
| Learned primitives analysis | 3 | Low | - |
| Latent space visualization | 1 | Low | Tom or Wei |
| RL planning downstream task | 2 | Medium | Priya |
| Failure case analysis | 0.5 | Low | (no owner yet) |

## 直接砍掉

Pixel-space 的 baseline model - 之前想做这个对比，但已经有文献做过了，没新意. 而且这个要训练时间很长，memory占用也多.

多任务学习的实验 - 我们的数据集只有picking，没法真的做multi-task. 可能future work里mention，但不必要现在做.

Cross-embodiment transfer，这个太野心大了，我们现在只有一个gripper. 下一篇论文再说.

Uncertainty quantification - 想过用Bayesian approach，但这个会让模型复杂度翻倍，deadline之前绝对做不完. 标注一下 [[Paper 2 outline]] 的future work里面.

## GPU 预算

根据 [[Compute budget]]，我们现在还剩大约12 A100-days 这个月. 看上面的list，must-have的大概需要9天（包括Tom的real gripper validation），这样就没什么余量了. Nice-to-have里面的RL planning (2天) 和learned primitives (3天) 不太可能同时做.

需要和Marta再confirm一下排队的情况，特别是这周Okafor的其他项目有没有优先级. 可能要push一些runs到下周.

估算：
- Must have: ~9 days
- Best-case nice-to-have: 2 days (选其一)
- Slack: 1 day

## Owners

- **Priya**: Contact loss ablation (3天), RL planning实验如果决定做的话 (2天)
- **Tom**: Real gripper validation (2天GPU + 数据采集), latent space viz (可选)
- **Wei**: Rollout error (1天), trajectory accuracy如果需要额外validation
- **Marta**: GPU scheduling, 帮忙确保所有runs按时完成
- **Me**: 写代码连接这些实验和 [[Ablation table template]]，确保结果格式一致，给 [[Deadline plan#Timeline]] 里面的mid-September deadline赶得上

需要开会review一遍优先级. 周一和Priya, Tom过一遍时间表, 确保 [[2026-10-01 Paper submission sync|paper submission sync]] 前所有东西都ready.
