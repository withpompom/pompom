---
tags:
  - research
  - research/robot-learning
---

# Offline RL vs BC

## Case for offline RL

IQL and similar methods theoretically give you more out of a small dataset. They learn a value function that stays conservative off-policy, which should let us improve over the demonstrations without chasing reward outliers. Tom's peg-insertion results looked promising before the gripper firmware broke, so there's evidence it works when the setup is stable.

Also, offline RL doesn't suffer from [[Behaviour cloning compounding error]] the same way BC does. With BC, small action errors accumulate exponentially over a rollout because we drift off-distribution. A learned value function in principle handles that better, and the conservative constraint keeps us from flying off into nonsense.

## Case against

But honestly, tuning IQL on 50 demos is brutal. The hyperparameters are fiddly: quantile level, temperature, the expectile threshold. I spent two weeks last month chasing divergence before realising I'd set tau wrong. And [[Reward shaping annoyances]]: if we need a shaped reward, we get most of the tuning burden anyway because every signal I write gets exploited within hours.

BC just works. Give it 50 good demos, train for 50 epochs, and you get something that does the task maybe 70-80% of the time. The error compounds, sure, but on our short manipulation horizons (< 15 steps usually), it's not catastrophic. And when it fails, I know why: the action looked weird because it wasn't in the demo distribution.

With IQL, when it fails, I can't tell if it's the value function, the reward, the dataset quality, or hyperparameters. The debugging loop is longer.

## Decision

Sticking with BC for now. We have 50 good demos and 2 weeks to show something works. IQL is for when I have time to tune properly, or when 50 demos stop being enough. Maybe revisit after the gripper is stable and I've built better logging.
