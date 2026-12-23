---
id: 4b6m5jme96
tags:
  - research/robot-learning
  - idea
---

## Idea

Freeze a behaviour cloning policy trained on human demos. On top of that, train a small RL correction policy using PPO reminder that outputs residual actions (delta-a). The BC policy does most of the work; the RL part only learns to fix specific failure modes.

The appeal: BC is fast and stable for the bulk motion. RL gets a head start because it doesn't have to learn grasping from scratch. Smaller action space for RL means faster training and less exploration noise. Theoretically, you avoid the compounding drift that kills pure BC rollouts (see [[Behaviour cloning compounding error|behaviour cloning compounding error]]).

## Why it might help

Looking at Real robot failure log, we're losing ~15% of grasps in the last few centimetres. Depth noise jitters the gripper position, and BC just commits to whatever the demos showed. A residual policy could learn: when you see that particular depth pattern, tweak the approach angle by +2 degrees, or pause for 200ms. It's a smaller, more focused learning problem than learning corrections for the entire trajectory.

Also, if the residual network is tiny (maybe two hidden layers), it's easier to debug and less likely to forget the demos by drifting into weird state spaces.

## Risks

The whole thing assumes BC actually gets you 85% of the way there. If the base policy is already fragile or out-of-distribution on real sensor noise, the residual correction can't save it.

There's also a risk of the RL policy learning to exploit irrelevant correlations in the BC features. If BC's softmax attention is slightly biased, RL might latch onto that rather than learning robust corrections. Need careful reward shaping, maybe penalise large deltas to keep it residual.

And we're adding another hyperparameter jungle (network size, reward scale, entropy coeff). Might be slower to tune than just fixing BC directly.

See also: [[PPO reminder]], [[Real robot failure log]]
