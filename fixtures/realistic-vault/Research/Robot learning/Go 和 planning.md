---
tags:
  - research
  - idea
---

## 围棋 的启发

Playing Go for the past year or so, I notice how much of the intuition is non-deliberative. You see a position, a few candidate moves just feel right without you calculating through variations. AlphaGo does something completely different - policy network, value network, MCTS - but the result *looks* like intuition because it doesn't need to plan ahead fifteen moves explicitly. 这让我想，maybe the model doesn't need to be perfect if the policy already encodes useful priors. See [[AlphaGo and world models]].

In Go the search space is huge but the rules are crystal clear. Every move is legal (围棋还有禁着，不过很少), every board state is fully observable. You can imagine three moves ahead almost costlessly. The reward is also simple - win or lose. 可是机器人呢？

## Search with a world model

I've been reading Dreamer and similar work. The idea is: train a generative model of the world, then use it to imagine trajectories and do planning inside the model's latent space. [[Dreamer notes (Robot learning)]] covers what I understand. Theoretically beautiful - you get a world model that generalises, and you can search over imagined futures without touching the robot.

In simulation this works reasonably well. We tried it on reaching tasks last term. 模型学会了 predict fingers 和 object，然后 actor 可以 plan through imagined rollouts. But the moment there's contact dynamics, everything gets weird. 见 [[世界模型 vs policy]].

## Why robots are different

Go has perfect information and discrete actions. Robot manipulation is neither. Contact is a discontinuity - touch the object, don't touch it. Friction, compliance, the gripper's state space is messy. You can't actually search as confidently because the model is uncertain *and* the environment is partially observable. 

棋盘是静止的，目标清楚。机器人要同时估计自己的状态、目标位置、对象在哪，然后预测接下来会发生什么。Model error compounds fast. Even small mistakes in predicting contact get amplified over two or three steps. 所以我们需要更短的 imagination horizons，或者混合策略和规划。

[[围棋与规划]] thinks through this analogy more carefully. The intuition doesn't quite transfer.
