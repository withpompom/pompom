---
tags:
  - paper
  - research/world-models
authors: Bruce et al.
year: 2024
venue: ICML
read: 2024-11-02
---

# Genie

## Summary

刚读完 Genie 论文，很酷但我需要冷静一下思考这个能干什么。基本上他们从 YouTube 和网络视频训练了一个 world model，没有任何 action labels。用 latent action codes 学出来可以 play 的世界 - like, you can actually steer things around in the learned representation. The scale is crazy: 11B params, trained on basically unlabelled internet video.

但这不是在学物理。This is learning "playability" in a much more loose sense - what happens when you press buttons, which levers do things, spatial relationships. Generative model trained on video sequence prediction basically.

## Latent action model

关键想法是 action codes 完全是 discovered，not supervised. 模型学出一个 action space (某种 discrete tokens) that makes video prediction work better. Turns out these codes 对应真实的、有意义的 control -你可以 condition on action code 然后 world model predicts forward. 他们的例子是游戏、人物运动，简单的 scene manipulation.

很 clever，但 latent actions 在这些视频里不需要对应物理上的真实。可能是学了"什么样的变化在视频里常见"而不是"物理会怎样发生"。和 [[Is Sora a world model]] 的问题一样吧 - realistic ≠ controllable for real tasks.

## 限制

> [!warning]
> 没有接触、没有力反馈、没有实际的 manipulation dynamics。所有东西都是学 2D 视觉变化。

这和 [[World Models|world Models]] 里 Ha & Schmidhuber 的车一样的问题放大了。他们可以在梦境里训练，但那是 pixel space，不涉及 contact。我们的 soft gripper project - 需要学接触模型、finger compliance、object deformation。这个方法学不了。

还有就是 generalization。internet videos 里那些东西和我们实验室的 setup 差别太大。他们有充足数据和计算，我们没有。见 [[Reading Genie and big video models]]。

## Relevance

对我们的工作，直接用不上。But 想法值得偷 - maybe 可以用 latent action discovery 的思路在小一点的 domain 上试？比如已经有 action labels 的数据，但想学出 meaningful latent space。

关键是他们证明了 large video models 能 discover 控制相关的结构，即使没有监督信号。这个是真的。但从 internet video → real robot manipulation，还差很远。
