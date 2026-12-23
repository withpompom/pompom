---
tags:
  - research/world-models/eval
  - research
status: done
project: World model paper
---

## Setup

Ran the sweep last week with the transformer model on the push task. Horizon 4 up to 24, step size 2, five seeds each. Using the [[CEM planner settings]] we've settled on - 512 samples, 6 iterations, top 10% elites - but varying only the horizon T. Latent space is 32-dim, trained on ~200k push demonstrations. The task is reaching a target position within 2cm.

Model was trained with open-loop rollouts during learning, so it's seen the kinds of trajectories we'll plan with. But that doesn't save us here.

| Horizon | Success Rate | Avg Final Distance (cm) | Std Dev |
|---------|--------------|------------------------|---------|
| 4       | 68%          | 3.2                    | 1.1     |
| 6       | 74%          | 2.8                    | 0.9     |
| 8       | 76%          | 2.6                    | 0.8     |
| 10      | 77%          | 2.5                    | 0.7     |
| 12      | 78%          | 2.4                    | 0.7     |
| 14      | 76%          | 2.7                    | 0.9     |
| 16      | 72%          | 3.1                    | 1.2     |
| 18      | 66%          | 3.6                    | 1.4     |
| 20      | 64%          | 3.9                    | 1.6     |
| 22      | 62%          | 4.1                    | 1.8     |
| 24      | 61%          | 4.3                    | 1.9     |

Peak is clearly at 12 steps. Not surprising but frustrating. The curve is smooth - no weird bumps that would suggest bugs.

![[Attachments/loss-curve.png]]

## Results

The optimizer does find better solutions as we increase horizon to 12. Longer plans give more degrees of freedom, so the CEM sampler explores more of the action space and finds trajectories that get the gripper closer to the target. Makes sense.

But beyond 12 everything degrades linearly. By horizon 24 we're back to 61%, barely above the shortest horizon. The planner isn't getting stuck - CEM still converges and produces low reconstruction loss in the latent space. But those low-loss trajectories don't work in reality.

Tested this on the physical gripper too (just a few trials, not systematic). At horizon 12 the success rate drops from 78% to 72%, which is expected - simulation doesn't capture everything. At horizon 24 it's 58%. So the sim-to-real gap is there but not the main driver.

## Why long horizons fail

It's [[Why does rollout drift]]. After about 12 steps the compounding error in the world model predictions becomes too large. The latent space drift accumulates - small errors in z_t lead to larger errors in z_t+1, cascading through the trajectory. By step 20-24 the model is essentially hallucinating what the gripper can reach.

The CEM planner doesn't know this is happening. It minimizes reconstruction loss in the latent space, which is a proxy for "does this trajectory make sense to the model". But the model has degraded so far by step 24 that low reconstruction loss is meaningless. The planner finds solutions that look good in the degraded latent representation but fail in the real world.

Also, the posterior-prior mismatch gets worse with longer rollouts. During training the model saw short trajectories with frequent resets. Now we're asking it to plan 24 steps open-loop, which is outside its training distribution. The prior starts to dominate and the latent trajectories become less constrained by physics.

Gripper pose is probably under-represented too. We encode the full state but the latent space might not allocate enough capacity to gripper orientation. Over 24 steps even small orientation errors compound into significant position errors at the gripper tip.

## Next experiments

Need to test whether adding uncertainty penalty in latent planning helps. See [[潜空间规划的想法]] - the idea is to punish the planner for exploring regions where the model is uncertain. If we can make CEM aware of model degradation it might stay in the safe regime.

First I'll run this on the push task with horizon 16-24. If uncertainty penalty works there, try it on the soft gripper grasping task which has worse model error.

Also want to do [[Latent planning ablation grid]]: cross CEM samples (512, 1024, 2048) with horizons (8, 12, 16, 20) and see if more samples at longer horizons can push past the 12 peak. My intuition is no - more samples won't fix compounding error - but worth checking.

Finally, revisit the training data. Maybe training on longer trajectories (or trajectory segments) would help the model generalise to longer rollouts. Would need to change the dataset pipeline though. Tom mentioned he has some longer push sequences from the failed grasps; could patch those in.

The peak at 12 is real. Pushing past it needs a different approach.
