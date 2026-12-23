---
tags:
  - research/world-models/latent
  - research
---

## Conditioning methods

Action conditioning in video prediction can be injected at several points in the architecture. The most straightforward is concatenation: append the action (or action sequence) as additional channels to the input frame, or flatten it and concatenate to the latent representation before decoding. This works but is crude, the network has to learn to route the action information through all the layers.

More structured approaches use FiLM (Feature-wise Linear Modulation) or adaptive normalization, where the action modulates the parameters of batch norm or instance norm layers. This gives the action a more direct influence on the feature transformations. Some recent work conditions on action embeddings rather than raw actions, learning a projection that captures action semantics.

For sequential prediction (predicting multiple steps ahead), there's a choice between:

| Method | Mechanism | Pros | Cons |
|--------|-----------|------|------|
| Open-loop | Concatenate entire action sequence upfront | Simple, deterministic | Errors accumulate; no feedback |
| Recurrent | Feed action at each step, reuse hidden state | Can attend to state | More complex training |
| Latent plan | Encode action sequence to latent, condition decoder | Flexible representations | Harder to debug conditioning |

Temporal convolutions and transformers have also been explored, allowing the model to learn interaction patterns between actions and visual features over time.

## Failure ignoring actions

The most common failure mode is that the model learns to ignore the action input entirely and predicts the next frame(s) as a deterministic function of the input frame alone. This happens because:

1. **Easy baseline**: predicting from the current frame alone is often good enough to get reasonable pixel-level metrics, especially in low-action regimes. The network finds this shortcut early in training.

2. **Action entropy**: if actions are high-dimensional or stochastic in the dataset, or if the dataset has many near-identical actions with different outcomes, the model may give up on using action information.

3. **Poor conditioning signal**: weak architectural choices for conditioning (e.g., simple concatenation to a bottleneck) mean the gradient signal for learning to use actions is noisy.

We've seen this in [[Tom video baseline]]: PSNR is respectable but the action input is not being used at all. The network is essentially memorizing static backgrounds and predicting minimal motion.

This is where [[FVD is not enough#The problem]] becomes relevant. A model that ignores actions might score well on FVD (Fréchet Video Distance) if it predicts plausible-looking frames, but it will fail catastrophically for control tasks. Two models with nearly identical FVD can differ by 20 percentage points in downstream planning success because one actually uses actions and the other doesn't.

Debugging requires instrumenting the network: ablating the action input (does performance drop?), computing the mutual information between actions and predicted frames, or checking if action gradients flow properly through the conditioning layer.

## Benchmarks

Several benchmarks exist for evaluating action-conditioned video prediction:

**RoboNet**: Large-scale real robot manipulation dataset. Videos are relatively short (typically 30 frames), resolution 64x64 or 128x128, with joint angles as actions. Strong baseline here is ~0.85 SSIM.

**BAIR Robot**: Pushing with a planar robot arm. 64x64, cheap to collect, and has become a standard for early results. Baseline SSIM ~0.9.

**Widowx Benchmark**: Tabletop manipulation with a wider range of objects and grasping. More visually diverse than BAIR.

**Kinetics-based synthetic**: Some groups use rendered environments (e.g., Atari, dm_control) where ground truth actions are clean and environments are deterministic. Useful for controlled experiments but less relevant to real robotics.

For soft gripper work, we'd ideally want a benchmark with deformable objects and contact-rich dynamics, but that's rare. Most existing benchmarks focus on rigid body pushing.

## Relevance to my work

We're building learned world models for soft gripper manipulation, which is harder than rigid pushing because the gripper itself deforms and the dynamics are continuous and nonlinear. We can't just lift a benchmark baseline.

[[Visual Foresight]] is the closest precedent: they used video prediction + MPC for rigid pushing without rewards, showing that predicting forward and replanning works for real manipulation. Their model was much simpler (convolutional latent dynamics, frame differences) but the core insight is solid: if you have a model that respects actions, you can plan with it.

Our gripper introduces new challenges: the actions (tendon pressures, finger positions) have nonlinear effects on gripper shape, and the gripper interacts with objects in ways that are hard to predict from pixels alone. We might need either richer state representations (e.g., incorporating depth or proprioceptive feedback) or better action conditioning than standard concatenation.

> The action signal should flow through the model, not around it. If metrics are good but actions don't matter, the model is not learning control affordances.

This is the key point we need to remember when we start Tom's experiments. Action conditioning is not an afterthought; it's the core of the model's utility.
