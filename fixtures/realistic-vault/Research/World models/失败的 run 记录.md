---
id: 0g22pq2z69
tags:
  - research/world-models/runs
---

这周挺糟的，三个 run 全崩了。记一下，免得重复踩坑。

## Run 11

Started Monday morning, looked fine for 20k steps. Then the reconstruction loss just kept climbing, 不对劲。Checked the normalisation: the action preprocessing was scaling to [-1, 1] but I'd changed the data pipeline last week and forgot to update the stats. By the time I noticed it was already 8 hours wasted. Should've run the overfit-one-batch sanity check first. Tom asked why I looked annoyed; didn't want to explain I'd just lost a day to careless mistakes.

## Run 12

Tried again Tuesday with correct normalisation. Got to 35k steps before everything went sideways, KL term spiked to NaN. Must've been the lr schedule. After Marta did the cluster restart last week I think something got reset. [[Run 14 diverged]] has more details on this, but it's the same issue. Didn't investigate properly at the time, just killed it and moved on. Stupid.

## Run 14 之后

重新开始前查了一遍 [[Debug checklist]]。数据顺序对，normalisation 对了，action alignment 检查过了。But run 14 still went sideways around step 40k. KL exploded again. 肯定是 warmup schedule 在 restart 之后没有正确 restore。

| Run | 失败的步数 | 原因 |
|-----|----------|------|
| 11  | 20k+     | Bad normalisation, forgot to update stats |
| 12  | 35k      | NaN in KL loss, lr warmup issue |
| 14  | 40k      | KL divergence, same warmup problem |

三天就这么没了。太气人了。

## 教训

需要更严格一些。Before every run: sanity checks, one batch overfit, 检查 scheduler config。And honestly, should've kept [[Failure log]] from the start, just a simple dated record of what went wrong and why. 现在只能从 slack history 翻，太low efficiency了。也许把这个提给 Dr Okafor，坚持团队一起记，这样 Wei 和 Priya 就不会踩重复的坑。

下次不要这么急。Sam 说我最近太紧张了，可能影响了工作。明天早点睡，周末好好骑车散心。
