---
authors: OpenAI et al.
year: 2019
venue: arXiv
read: 2024-06-14
---

# Dactyl 灵巧手

## Summary

OpenAI's Dactyl system - in-hand object reorientation with a multi-fingered hand, first the cube then Rubik's cube. The papers (Andrychowicz et al. 2018-2020) are all about sim-to-real transfer via extreme domain randomization. 13,000 years of simulated robot-hours to learn dexterous manipulation. Impressive? Yes. Reproducible? I have doubts. #paper #research/robot-learning

The core trick: don't try to make the simulation accurate. Instead, randomize everything so heavily that real-world variation becomes just another point in the distribution the policy has seen. Textures, friction coefficients, object mass, camera parameters, lighting, hand geometry itself. Then the real system, despite being different from any single simulation, falls within the range of experiences.

Technically sound as a proof-of-concept. But the engineering and compute requirements are astronomical. 和我们的小项目完全不一样 - we're trying to learn useful representations with soft grippers and limited GPU hours, not brute-force a solution with a thousand simulated robot-hours per real-world minute of interaction.

## Training setup

They use a multi-fingered hand (dexterous, 24 DOF) in PyBullet. The policy is trained with [[PPO]], which is fine - standard choice, nothing surprising there. The network takes proprioceptive input (joint angles, velocities) and images from multiple camera angles, outputs joint torques.

The real system has pressure sensors, IMU, RGB cameras. But the sim observations are deliberately noise-free and perfect - the randomization happens in the *environment*, not the observation noise. This is important: 他们随机化的是环境物理参数，而不是传感器噪声. The reasoning is that transductive sim-to-real (randomizing the exact distribution of visual/proprioceptive noise) is harder to get right than just making sure the policy works across wildly different physics.

For the cube task: object starts in hand, needs to rotate to a target orientation. Reward is shaped by the angle error. For Rubik's cube: similar idea but the state space is discrete (cube configurations) and the task requires sequential multi-step manipulation. Much harder.

Training takes weeks on a cluster. They use frame stacking (past few observations), entropy regularization, PPO's clipped surrogate objective. The policy becomes a massive lookup table across all those randomized simulations.

## ADR 自动域随机化

ADR - Automatic Domain Randomization - is their main contribution beyond basic [[Domain randomization#Idea]]. Don't hand-tune the randomization range. Instead, procedurally adjust the range of each parameter (friction, mass, lighting intensity, camera noise) based on whether the policy is failing or succeeding.

算法很简单: if the policy learns too easily, *increase* the randomization range. If it fails too often, decrease it. This keeps the policy on the edge of its capabilities - exploring the frontier of sim-to-real transfer without wasting compute on overly wide ranges.

The results are impressive: an untrained (in real) multi-fingered hand can pick up a cube, rotate it, flip a Rubik's cube. But to achieve this they need:
- 13,000 years of simulated experience (wall-clock: weeks on many GPUs)
- Randomization over friction $\mu \in [0.1, 2.0]$, mass variations of +/- 50%
- Camera pose jitter, lighting color temperature variations
- Hand geometry perturbations

The search space is enormous. The policy that emerges is conservative - it has to work across all these scenarios. See [[Domain randomisation]] for more thoughts on this trade-off.

> [!warning]
> The policy is deterministic once trained. But the massive randomization during training means it doesn't rely on precise hand geometry, object properties, or camera calibration. This is the whole point. In practice, you still need careful hardware setup. 看起来像是一个演示，不一定能scale到其他手的构型或物体.

## My take

Technically impressive. The paper is well-written, the experimental validation is careful (real-world videos, not just sim metrics). The Rubik's cube is genuinely hard. 但是...

First: reproducibility. They don't release code or trained models (或者现在已经开源了？need to check). The training depends on so much tuning - which parameters to randomize, the ranges, the curriculum schedule. Trying to reproduce this on different hardware would be painful.

Second: 这是蛮力方法. Use enough compute and randomization and you can brute-force transfer learning. 很expensive，not particularly elegant. Compare to trying to understand *what* the hand actually needs to learn about manipulation - contact dynamics, compliance, force control. Dactyl ignores all this and just optimizes for rotation speed in thousands of scenarios.

Third: generalization is narrow. The policy works for in-hand reorientation of that specific object. You want to manipulate a different shape? Train a new policy. Sam asked me last week whether this means robots can do dexterity, and I had to say: this one robot can do this specific task, really well. That's not the same as dexterous manipulation being solved.

That said - it's a genuine achievement. The video is striking. 而且这种方法可能对某些实际应用有用，比如物流中心的单一任务. 我们在软抓手上走的是另一条路：学习更好的representation，少一点compute，更多地理解实际物理. 两种方向都有价值.

Need to revisit the ADR algorithm for the soft gripper context. 可能不需要那么extreme的randomization.

See also: [[Soft grippers review 软体抓手]]
