---
tags:
  - paper
  - research/robot-learning
authors: Haarnoja et al.
year: 2018
venue: ICML
read: 2024-08-27
---

## Summary

Soft Actor-Critic is the standard off-policy algorithm for continuous control. Haarnoja et al. show that maximizing entropy alongside the RL objective prevents premature convergence and exploration collapse - crucial for robot learning where you can't afford to get stuck in local optima. The algorithm uses three networks: policy (actor), Q-function (critic), and sometimes a separate target Q. Updates are stable because it's off-policy, so you can reuse old experience. Much easier to tune than [[PPO]] and doesn't require careful clipping. The entropy temperature $\alpha$ is learnable, which is neat.

## Entropy term

The key insight is the objective:

$$J = \mathbb{E}_{s \sim \mathcal{D}}[\mathbb{E}_{a \sim \pi}[Q(s,a) - \alpha \log \pi(a|s)]]$$

The $- \alpha \log \pi(a|s)$ term encourages the policy to stay stochastic. Without it you get deterministic policies that are brittle - one false move and the gripper commits fully to a bad trajectory. With entropy, the policy explores naturally and gracefully degrades. The temperature $\alpha$ controls the trade-off; learning it rather than hand-tuning is elegant.

For discrete actions this is harder because entropy only makes sense in certain parameterizations, but for continuous actions with diagonal Gaussian policies it's straightforward.

## Wei's experiments

Wei's been using SAC on the real gripper for 3-4 months now. The learned world model gives him latent state, and he trains the policy in that latent space to push and grasp objects from cluttered scenes. He says convergence is stable - no sudden crashes or wild exploration like he got with earlier attempts. The entropy regularization stops the learned policy from becoming overconfident about which grasp angle is "correct", which helps generalize to new object geometries.

Main annoyance: the replay buffer management. Wei resets it periodically to avoid stale experience, but even then there's memory overhead on the lab machine. Tom suggested prioritized experience replay but we haven't implemented it. Otherwise it just works.
