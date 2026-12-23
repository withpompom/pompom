---
tags:
  - research/world-models
  - research
status: active
---

# 和 Wei 讨论 data split

## Wei 的问题

Wei came to me after lab meeting, worried about his [[Wei ablation]] results. The latent size comparison looks clean enough (256/512 basically the same, 64 drops off), but when he tested on held-out episodes from the same operators, performance tanked. 我觉得不对劲。We've been doing random train/test split on [[Teleop data collection]], but I think that's the real problem here - we're mixing episodes from the same operator session across train and eval. That's not a realistic test of generalization.

之前在 [[Overfitting to teleop demos]] 里我写了，model 对 demo distribution 过拟合的问题。这个 data split 可能是症状，不是病因。but if we're contaminating the eval set with data from the same person's session, we'll never catch the actual off-distribution failures.

## Why session split

When one operator does a session, 有特定的 speed, pressure patterns, recovery behaviors - all of that gets baked into the data. If training sees other episodes from the same session (just random shuffled), it's basically overfitting to that operator's "dialect" of the task. Random split doesn't catch this at all.

Split by operator session means: if Wei's session 3 is in eval, then all of session 3 stays in eval. Period. Other sessions from Wei still train the model, so we're not removing data, just respecting the temporal/behavioral structure.

## 结论 and next steps

- [x] Explain to Wei why this matters
- [ ] Create [[Operator session split protocol]] - need to document how to tag episodes with session ID, ranges, operator name
- [ ] Wei redo his ablation on session-split data. 这个很重要。if latent 512 still looks good on proper eval split, that's meaningful. if it degrades, we know there's something else wrong
- [ ] Check [[Wei project check-in]] - this delay is fine, better to get the right answer

He seemed relieved when I explained it. Not his fault the split was wrong from the start. 我们一起看了 raw footage logs from [[Teleop data collection]]，大概 15 sessions 有标记好的 timestamp。enough for a proper split.
