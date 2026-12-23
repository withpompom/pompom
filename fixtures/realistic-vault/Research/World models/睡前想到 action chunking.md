---
id: fzh7849kt0
status: draft
---

## 想法

Late night thought (3am, can't sleep): what if instead of predicting next frame pixel-by-pixel, we predict action chunks? Like, 3-5 timestep blocks of (action, resulting state change). 感觉可能能减少 compounding error 因为你不是在一步一步地 propagate 误差...

Actually not new, people have done this. But for world models specifically - we're already struggling with [[Why does rollout drift]], and 多步预测 just makes it worse. 如果我们直接学 "这个gripper动作会导致这个物体移动这么多" 而不是学像素级别的变化，maybe the model learns something more robust? #idea

The soft gripper 特别难建模 because it's deformable - 小的pixel误差在第二步、第三步就 explode 了。But if we frame it as "给定当前状态和一个action chunk，预测 gripper configuration + object pose change"，那就不是 pixel-space 问题了。

## Why it might help

Chunks would compress the prediction task - fewer outputs to predict means lower dimensional regression problem. And we could weight chunks differently, like [[Multi-step loss weighting]] but at a coarser granularity.

Also, action chunks match what we actually care about for planning: we don't plan per-timestep, we think in 几个动作 then commit. So if the model is trained on chunks, maybe the latent space naturally aligns with planning horizons?

## 不确定的地方

How do you actually use this for planning though? If I predict chunks, do I just search over chunk sequences? 那感觉像 discrete planning，不知道能不能和gradient-based planning结合. And 怎么处理variable-length trajectories，要chunk-aligned吗？

Also worried it's just 换个方式encode同样的信息，不会真的减少error. Need to actually try it. Priya might have thoughts on this - ask her next week.
