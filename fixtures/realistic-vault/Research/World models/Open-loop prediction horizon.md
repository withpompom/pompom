---
id: ws4z3495t9
tags:
  - research/world-models
status: active
---

# Open-loop prediction horizon

## Metric

We measure how far the model can predict forward without closed-loop correction before visual quality degrades too much for planning. On the pushing dataset, I'm tracking prediction error frame-by-frame and flagging the point where objects start to visibly smear or drift off their true trajectory. This isn't a single number - it's where the model's predictions stop being useful for actually executing a plan.

## Numbers

On average, 12 steps. Sometimes 10-14 depending on the push complexity and initial state. After that, the gripper and object positions drift enough that a trajectory planned using those predictions will fail on the real robot.

| Condition | Steps | Notes |
|-----------|-------|-------|
| Simple linear push | 13-14 | Cleaner, model stays stable longer |
| Multi-contact push | 10-12 | Gripper occludes object, harder to track |
| High-friction surface | 11-13 | Less slipping, more predictable |

FVD on this same data looks fine out to 20-30 frames - the frames look reasonable to a metric. But [[FVD is not enough]] shows this doesn't translate to planning success. We've seen it: models with similar FVD scores differ by 20 points in whether a planned push actually works.

## Thoughts

12 steps is... not great for long-horizon manipulation. I need to think harder about why this horizon is so short. [[Why does rollout drift#Hypotheses]] covers the obvious culprits - compounding prediction error, posterior-prior mismatch between training and rollout. But I think the gripper pose is being under-represented in the latent too. The model sees pixels, not joint angles, and it's harder to recover precise gripper state from images when the gripper self-occludes.

The pushes I'm testing are only 20-25 steps long anyway, so 12 steps open-loop means I'd need to correct halfway through. That's actually workable for the soft gripper project - we can do visual servoing at intermediate waypoints. Still, the core issue bothers me. Need to try latent space analysis, maybe probe what the model actually knows about gripper configuration.
