---
id: nqjm7nzept
tags:
  - paper
  - research/robot-learning
authors: Zhao et al.
year: 2023
venue: RSS
read: 2024-10-22
---

# ACT and ALOHA

## Summary

Zhao et al.'s action chunking transformer (ACT) is a solid approach to imitation learning for manipulation. They built a low-cost bimanual rig called ALOHA (A Low-cost Open-source Hardware System for Bimanual Manipulation) and trained it on around 50 demonstrations per task. The key insight is chunking: instead of predicting single actions frame by frame, the policy predicts sequences (chunks) of actions at once. This reduces compounding error and makes the policy more stable on real hardware.

The paper is worth reading carefully because it handles the multimodal problem differently than [[Diffusion Policy]], and the engineering is practical. They use ResNet-50 for vision and a transformer decoder to predict action chunks. Tasks include opening a cup lid, stacking blocks, meat scooping (which is messier than it sounds), and insertion tasks. The bimanual aspect matters because symmetric tasks are common in manipulation and the rig lets you collect data efficiently with two arms moving in parallel. [[Mobile ALOHA]] extends this to mobile bases, but the core ACT method is what makes the static version work.

#paper

## Action chunking

The core idea: instead of autoregressively predicting the next action conditioned on the previous action, predict a chunk of 100 future actions all at once from the current observation. This is [[ACT action chunking]].

Why does this help? In standard autoregressive policies, a small error in action prediction compounds when you feed the predicted action back as input for the next step. By the 10th predicted frame you are already drifting. With chunking, you predict far ahead, and the model learns to be smoother because it sees longer-horizon consequences in training data.

The transformer decoder takes:
- Vision features (ResNet-50 backbone, frozen)
- Current joint states (proprioception)
- Outputs: a sequence of predicted joint deltas for the next 100 steps

They also introduce temporal ensembling on the output side, which I'll cover below.

The chunk length of 100 is empirically tuned. Shorter chunks (say 10) don't smooth enough. Longer chunks (500+) are too hard to predict accurately and the policy gets stuck optimizing for the mean behavior. There is probably a sweet spot per task, but 100 generalises reasonably. See also [[动作分块的直觉]] for intuition in Chinese about why this matters.

- [x] Read ACT paper section 3 carefully
- [ ] Run ablation on chunk length with soft gripper pick task

## Temporal ensembling

At test time, they do not just take the first predicted action. Instead, they use temporal ensembling: predict the next chunk multiple times by rolling out slightly overlapping windows, then average the predictions for each step. This is a post-hoc smoothing trick that costs nothing at training time but reduces jitter at inference.

For instance:
- Prediction 1: actions for steps [0, 100)
- Prediction 2: actions for steps [10, 110)
- Prediction 3: actions for steps [20, 120)

Then for step 10, you average the prediction of action 10 from prediction 1, action 0 from prediction 2, etc. Reduces variance without changing the mean policy.

| Ensembling strategy | Inference cost | Smoothness | Stability |
|---|---|---|---|
| No ensembling | 1x | Baseline | Baseline |
| Temporal ensembling (3x) | 3x | Better | Better |
| Temporal ensembling (5x) | 5x | Best | Best |

On hardware you can afford 3-5 forward passes per timestep. More helps but with diminishing returns.

## Hardware cost

ALOHA is designed to be cheap. Two UR5e arms (used, ~$8k each), Robotiq grippers, standard industrial cameras. Total build cost around $30-40k. This matters because it means the entry barrier for a lab to collect bimanual manipulation data is much lower than before.

They use teleoperation for data collection: a human operator uses leader arms (low-cost haptic devices) and the robot arms (followers) mirror the motion. Closed-loop vision feedback helps the operator see what the robot sees. With two arms you can collect data from both simultaneously, so 50 demos means effectively 100 arm-level trajectories.

The low cost is not just financial. It means you can iterate on the hardware design (grippers, mounting, camera placement) without being locked into an expensive platform. Compared to custom high-cost rigs, ALOHA is refreshingly pragmatic.

See [[Mobile ALOHA]] for the next iteration which adds wheels and a torso.

## Compared with diffusion

[[Diffusion Policy]] also handles multimodal distributions but takes a different approach. Diffusion uses a learned noise process; ACT uses chunking and temporal ensembling. Key differences:

| Aspect | ACT | Diffusion Policy |
|---|---|---|
| Predictions | Chunk of 100 actions | Receding horizon of 8 actions |
| Multimodality | Gaussian mixture per chunk | Full diffusion model |
| Inference speed | Single forward pass | Multiple denoising steps |
| Stability | Temporal ensembling | Learned diffusion schedule |

Diffusion is theoretically more principled for multimodal distributions. ACT is simpler and faster. In practice, on pushing/pick-and-place tasks they are competitive. Tom wants to try [[Diffusion Policy]] on the soft gripper pick task; I think ACT would also work but diffusion might handle the gripper's soft finger behavior (highly stochastic) better.

The chunking intuition from [[Attention Is All You Need]] is not the same as transformer positional encodings, but both are about encoding sequence structure. ACT's transformer decoder learns to attend to the current observation and predict ahead; it is not doing causal attention like language models.

Key takeaway: chunking is a simple and practical idea that works. Not novel in spirit (sequence prediction is old), but in the context of manipulation with limited data and real hardware, it is an elegant solution.

- [x] Understand temporal ensembling mechanics
- [ ] Benchmark ACT vs Diffusion on our pick task with comparable hyperparameters
