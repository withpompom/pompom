---
tags:
  - research
  - idea
---

## 问题

Soft gripper project needs to decide: 世界模型在 policy learning 里到底应该是主角还是配角? Replace the policy network entirely, 还是就在 planning 阶段辅助一下?

Dr Okafor 说 Dreamer 的结果很好，但那是 visual control，我们这边是 proprioceptive + tactile，contact dynamics 会把 learned model 搞得很复杂。Tom 昨天跑的 pixel prediction 已经够差的了。能 generalize 到真实世界吗?

## Option A, world model as planner

Use RSSM latent state 直接 imagine rollouts，然后让 actor-critic 在想象里训练。[[Dreamer notes (Robot learning)]] 提到的想法。优点是 sample efficient，不用那么多真实交互。问题是 contact-rich 任务里 model errors 会累积，而且 gripper 的 dynamics 本身就很复杂 - compliance, hysteresis 这些东西不好 learn。

If we go this way，需要花很多时间 debug 模型的准确性。But maybe worth it? Might actually be more generalizable 长期来看.

## Option B, auxiliary loss

Keep the policy as the main learner, 但 world model 只在 planning horizon 比较短的时候帮忙 - maybe 5-10 steps lookahead，给 policy 一个 auxiliary loss。类似 MBPO 的想法，但对 contact 更小心。

Model doesn't need to be perfect，就是给一点 structure。Policy 最后还是靠 real interaction 学，更稳定。缺点是 sample efficiency 不会有那么大提升.

## 我的倾向

现在倾向 Option B。We're not at the scale where Dreamer-style 完全 dream-based learning 对我们有意义，而且 soft gripper 的 dynamics 太 stochastic 了。

Two testable things:
1. Train two policies: one with auxiliary world model loss, one without. Compare sample efficiency over 100k interactions. If auxiliary helps, should see it early.
2. Rollout predictions 10 steps forward on held-out test sequences, compare to actual data. If model error grows faster than 0.5 steps, auxiliary won't help anyway - 就放弃.

Need to check [[World model reading list]] 里有没有人试过这个 trade-off.
