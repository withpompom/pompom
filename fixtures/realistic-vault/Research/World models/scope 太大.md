---
id: qm2x3zreq4
tags:
  - research
  - idea
status: active
project: World model paper
---

## 问题

[[Paper 2 outline]] 现在太野心勃勃了。想证明 latent world model 在软夹爪上work，还想show video prediction quality，还要用 contact 作为auxiliary signal，还想对比三个不同的 planning算法。太多了。每个都想做好就没有一个能做透。

Talked to Okafor after group meeting. He said 一句话就解决了: pick one claim and do it well. [[Meeting with Okafor]] 给了我方向。不是说 video quality 没有意义，就是这个paper不是地方证明。

## What to cut

- [x] Video prediction metrics - yes, 我们的latent prediction 比ground truth low level，但这不是重点
- [x] Three planning baselines - keep MPC only，simpler story
- [ ] Contact-aware loss - actually keep this, it's the novel part
- [x] Gripper morphology variations - was thinking maybe test on two versions，too much。Stick with one.
- [x] The long evaluation on simulation generalization - 这个可以是future work

## What stays

Single claim: contact-aware latent models improve real-world manipulation planning on soft grippers. That's it. 

Real robot experiment only. 不要simulation对比了。We have decent sim2real numbers from paper 1 anyway. Just show: model学到东西 ↦ planning成功率up。

- [x] Soft gripper pushing/grasping tasks (real data we already have most of)
- [x] Contact prediction as auxiliary head during training
- [x] MPC baseline for planning
- [ ] Write up first version by end of month - need those real-robot success rates for Okafor by then

Feels better. More focused. 小雨 said yesterday that she got rejected from a top conference因为scope太大，结果revise的时候反而improve了文章。Maybe this is good thing.
