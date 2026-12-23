---
id: jqgbm3wkrg
tags:
  - paper
  - paper/to-reread
authors: Levine et al.
year: 2020
venue: arXiv
read: 2024-01-22
---

Levine's offline RL tutorial clarified a lot about why this matters and where things go wrong.

## Why offline

The motivation is obvious: we have fixed offline datasets (robot logs, human demos, whatever) and we want to learn from them without online interaction. Online RL is expensive. For manipulation especially, every trajectory costs real time and hardware wear. [[QT-Opt]] shows the scale people aspire to but realistically, who has the budget for 580k grasps across 7 robots? Offline learning from what we've already collected is the practical path.

## Distribution shift

This is the core problem. Naive off-policy methods (standard Q-learning or actor-critic) assume the replay buffer represents states the policy will visit. But if you train on offline data then deploy the policy, it immediately goes off-distribution - it visits states the dataset never saw. Then the learned Q-values are unreliable garbage for those states. You get extrapolation error and the policy chases phantom high-value actions.

CQL and IQL handle this differently. CQL pessimistically underestimates Q-values outside the data distribution. IQL sidesteps Q-functions entirely and does implicit conditioning on the dataset. The key is: don't trust your estimates where you have no data. Levine emphasizes this over and over. It's not fancy, it's just honest about uncertainty.

I need to reread both papers properly - skimmed them but the details matter for actually implementing.

- [x] Listen to tutorial
- [ ] Reread CQL section carefully
- [ ] Reread IQL section and think about soft actor-critic bits
- [ ] Check if IQL suits the gripper data better than naive Q-learning

## To do

Also thinking about [[Hindsight replay]] - the idea of relabeling failed trajectories with achieved goals is elegant for sparse reward. Our gripper produces lots of trajectories where it grasps "something" but not the target object. Could we relabel those as reaching goals and learn something useful? Worth experimenting.

And honestly, comparing offline RL to behavioral cloning: see [[Offline RL vs BC]]. For 50 demos, is it worth tuning CQL or IQL when a BC baseline might just work? Tentatively leaning toward: not yet. #paper
