---
id: swyn689fm0
---

## Priya 的原话

Priya stopped by the bench yesterday afternoon and pointed at the reward head outputs again. She was like, 看你这个 prediction，basically just spitting out the same constant value across different states. "Have you tried normalizing the rewards before they go into the head?" 就这么一句。

> Normalize the input, not the output. The head doesn't know what scale to expect.

Makes sense - we're feeding it raw grasp success signals (0 or 1 mostly) with huge variance, and it's just... giving up. Learning the mean is the lazy solution. #research/world-models

## 为什么可能有用

我想这就是 [[Reward head is lazy]] 的root cause。The network has no reference frame. If we normalize rewards to something like mean 0, std 1, the head actually has to learn something instead of collapsing to a constant.

也试过 reward weighting 之前，but normalizing the input signal is cleaner - don't need to fiddle with loss weights as much. 就给它 properly scaled inputs，let the head do its job.

Saw something similar in [[Priya 的建议]] about restructuring the metrics plots. Same principle really: give yourself the right representation and things become visible. #idea

## Test plan

Tomorrow morning 在 lab 跑几个 ablations:
1. Compute reward mean and std over the training set
2. Normalize rewards: (r - mean) / std before feeding to the prediction head
3. Keep everything else identical - same architecture, same learning rate
4. Log the head output distribution and prediction error across the validation set

Should see if the head actually learns some variation instead of just predicting 0. If it works, also try -1 to 1 scaling, see if that's more stable.

Okafor mentioned in standup that we need this sorted before the next dataset run anyway. Might as well check it properly.
