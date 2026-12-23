---
id: r7zqjd4jkn
tags:
  - idea
  - research/robot-learning
---

## 电话里说的

打给爸妈的时候，爸爸在厨房里折腾红油抄手。妈妈说他最近又开始研究火候了，说"手感"很重要，火大了麻油容易焦，太小火汤汁不够浓。我在听的时候忽然想到，这就是 manipulation 的核心问题啊。每个人做菜的方式都不一样，即使是同一道菜，but the 手感 varies so much。对应到 robot learning，我们的 manipulation data 往往来自很 limited 的 operators，usually PhD students or postdocs。结果 generalization 很差。

## The idea

What if we ask non-experts to teleoperate? 不同背景的人，不同的 cooking habits，不同的力度控制。这样 data distribution 会更 diverse。看 [[teleop 手感]]，VR 能给更好的 feedback，但我们需要很多人贡献数据，not just 我。问题是 [[Wei data collection day]] 时我们的 instructions 还不够 clear，so 数据质量很 inconsistent。

The hypothesis: 如果我们让爸爸这样的 non-roboticist 来做 teleop，he would naturally show us variations in gripper pressure, insertion speeds, 所有这些我们现在 miss 的东西。这 links back to [[给爸妈讲我的工作]]，because 我需要解释为什么这样设计数据集，而不是用 simulator。

## Could we test it

需要先 formalize 一下。What's the simplest manipulation task? Maybe soft gripper on 软面条 (the soft gripper can actually do this)。- [x] Sketch out protocol 下周跟 Priya 讨论 - [ ] Write clearer teleop instructions (learn from Wei's mistakes) - [ ] Find 3-4 collaborators willing to spend 2 hours on this - [ ] Compare learned models from expert vs non-expert data

记下了 [[周日电话]] 的时候突然想到的，need to revisit [[2026-06-08]] 的 notes 看当时还有什么想法。

#idea
