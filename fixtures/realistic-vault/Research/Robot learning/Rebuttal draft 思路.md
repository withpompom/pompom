---
id: qyfv6x6hgs
tags:
  - research
  - research/robot-learning
---

## Reviewer 1

这个 reviewer 最关键的问题是 sample efficiency。他说我们的数据集太小，只有 200 个 episode，没有说服力。我觉得他有点对，但不是完全对。我们的 gripper 本身是定制的，数据采集成本很高，200 已经是很努力了。但我们可以 concede 这一点，然后 push back：

我们可以加上用同一个 random seed 跑 10 遍的数据，看学到的 world model 的 variance。这样至少证明我们没有在 cherry-pick results。也要把 ablation 的所有 seeds 都写出来，不能只显示最好的一条。[[Eval protocol]] 中提到的东西其实就是为了解决这个问题。

关键是别防守太凶。Acknowledge that sample efficiency is a real concern, especially for real robot work. 然后说我们 validate 了 learned dynamics 在 sim-to-real transfer 上比 baseline 好，这本身就值得发表。不要声称我们的方法 data-efficient beyond what it actually is。

> [!warning]
> Do NOT claim our method is more sample-efficient than it is. That's defensive and wrong.

- [x] Get exact numbers on episode counts for reviewer to see
- [ ] Run 10 seeds on main experiments, report mean and std
- [ ] Recompute variance across random initializations in training

## Reviewer 2

这个 reviewer 完全 misunderstood 我们在做什么。他说我们的 novelty 就是"soft gripper + learning"，这是错的。我们的贡献是：

1. 一个实际可工作的 soft gripper 设计（mechanical novelty）
2. 学到 learned world model 可以比 hand-crafted model 更好地 capture the gripper dynamics under deformation（methodological contribution）
3. 在真实机器人上的 real-world validation

Reviewer 2 probably only read the introduction and skimmed figures。他说这就是把现成的东西拼在一起，这很不公平。但我不能太生气。看了 [[Reviewer 2 post]]，我想我应该等 48 小时再回复。现在冷静下来写。

要很有耐心地解释：soft gripper 的 control 之前没人做过，因为没有合适的 learned models for deformable structures。我们不是 just applying a standard method；我们 adapted dynamics learning to the under-actuated, highly nonlinear regime of soft grippers。这不是 incremental。

- [x] List all technical novelties separately
- [ ] Find one or two papers that tried soft gripper control without learned models and explain why they failed
- [ ] Emphasize the challenge-specific adaptations we made

## Reviewer 3

Reviewer 3 是友好的，主要问题是 evaluation 不够严格。他说我们的 benchmarks 可能 saturated，也担心我们没有报 variance across seeds。这正好对应 [[Benchmarks I do not trust]]。他的顾虑完全合理。

我们要 acknowledge 说我们的任务选择可能太简单了。然后说我们会：
- 加一个 harder manipulation task（maybe using the gripper for in-hand manipulation）
- 报告所有 seeds 的成功率分布，不只是平均值
- 加上 failure analysis，说明什么时候 learned model 会 fail

这个 reviewer 态度好，他是想帮我们变更好。回复的时候要 genuine。

- [ ] Design harder task: in-hand object reorientation with soft gripper
- [ ] Report full distribution of success rates across 5 seeds
- [ ] Add failure mode taxonomy

## 要补的实验

首先，整个 pipeline 重新跑一遍用 5 random seeds，报告 mean ± std。这最重要。

其次，关于 learned vs hand-crafted dynamics model 的对比，我要更仔细。现在的结果显示 learned 模型好，但 variance 大。要测试：是不是我的 hyperparameter tuning 不够？试试不同的 model 大小，不同的 training curve。

还有，加一个 harder benchmark。现在的 grasping task 太容易了，reviewer 是对的。做 pick-and-place with obstacles，或者 in-hand reorientation。这样才有说服力。

- [x] Run all expts with 5 seeds
- [ ] Tune learned model hyperparameters carefully, report ablations
- [ ] Design and validate harder task
- [ ] Write failure taxonomy for when learned model breaks down

## Tone

Keep it respectful and specific. Do not defend defensively. For R1，concede on sample size but explain why and show we've been careful. For R2，patiently explain the novelty without being condescending。R2 might just not have read carefully enough；happens all the time。For R3，thank them genuinely and show we're taking the feedback seriously.

不要 over-promise。不要说"我们会做一个超级新的方法"。说我们会用更严格的 evaluation 来 validate 现有的发现。这就够了。

Wait 48 小时再提交，不要在 emotional 的时候写。
