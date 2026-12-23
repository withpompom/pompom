# 组会 notes

## Tom 的报告

Tom presented the ablation results for the world model. 结果 honestly a bit disappointing - 他移除了 the auxiliary loss 后，performance 就掉下来了很多，but the drop 比预期大. We went through the numbers几遍. 他说 hyperparameters 可能需要 retune，但我觉得 there might be something else. The auxiliary loss 似乎 doing more heavy lifting 比我们想的多. Need to dig into this more carefully.

Priya raised a good point about the evaluation protocol. She asked whether we're being fair to the baseline when we train 的时候 the auxiliary loss 但 baseline 没有. 这很公平. Tom's been training on the same data for everyone - 但是 the architectural choices 可能偏向 towards 有 auxiliary loss 的版本. We should decouple this.

## 讨论

决定 to rerun two baselines with more careful hyperparameter search. 这个 will take another two weeks, 但是 worth it 如果我们想 publish strong results. 不想later 有人说 our comparisons 不公平.

Also discussed the next [[Lab meeting rota]]. Looks like 下周是 Wei 讲，然后 paper reading session. Reminder to update [[Tom 1-1 notes]] 关于 related work - 他还没开始写，这个 needs to happen soon before he gets deeper into experiments.

- [x] Review Tom's ablation numbers
- [ ] Set up rerun of baseline 1 with grid search
- [ ] Set up rerun of baseline 2 with grid search
- [ ] 找时间 sit down with Tom about related work section

## Action items

- [ ] Prepare materials for the two baseline reruns - need clean data pipeline and logging (我来) #work/admin
- [ ] Tom: start literature review for related work, aim for draft by 1-1
- [ ] Priya: help design fair evaluation setup with auxiliary loss ablation
- [ ] Me: review evaluation metric once baselines finish
