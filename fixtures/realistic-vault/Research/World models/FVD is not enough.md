---
id: 5j81nsa1zj
tags:
  - research/world-models/eval
---

# FVD is not enough

## The problem

Fréchet Video Distance is a standard metric for world models but it tells you almost nothing about whether the model is actually useful for control. We optimize FVD because it's convenient and differentiable, but two models with nearly identical FVD scores can differ wildly in planning performance. This is a real problem because we're not building world models for their own sake - we're building them to drive robot behaviour.

The disconnect is stark. High pixel-level fidelity doesn't guarantee accurate predictions of *dynamics* at the timescales and state spaces that matter for planning. A model can reconstruct fine details in the gripper while consistently mispredicting contact transitions, which ruins everything downstream.

## Evidence from my runs

Last month I trained three models on the soft gripper dataset with FVD scores of 0.42, 0.44, and 0.46 - basically equivalent by that metric. Planning success rates across 50 held-out episodes: 68%, 74%, and 88%. Twenty-point spread.

When I looked at the failure modes, the low-performing models weren't bad at rendering - their rollouts looked plausible. They just drifted subtly in object pose and contact state over 16 steps, accumulating errors that broke the planner's search. FVD wasn't sensitive to this because it averages across frames and doesn't weight contact-critical regions.

> Pixel metrics optimise for human perception, not robot success. We need metrics that correlate with what actually breaks plans.

#research/world-models/eval

## What to report instead

Stop reporting FVD alone. Use [[Eval protocol draft]] to measure planning success rate directly, alongside [[Success rate is not enough]] to capture what happened when plans failed - time to completion, regrasps needed, failure mode.

Include rollout prediction error at multiple horizons (1, 8, 32 steps) so we see where predictions degrade. And measure contact-event accuracy separately, because contact is what the planner cares about most but FVD treats it as a minor pixel feature.

This is more work but it's the only way to know if a model is actually useful for control.
