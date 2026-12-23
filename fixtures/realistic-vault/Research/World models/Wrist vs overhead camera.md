---
tags:
  - research/world-models
  - research
status: active
project: World models
---

## Setup

Trained three versions of the world model on the bin-picking task: wrist camera only, overhead camera only, and both combined. Using the same architecture (RSSM backbone) across all three, 50k episodes each. Wrist gives us proprioceptive feedback and direct tool perspective, overhead provides global context. Curious whether they're complementary or redundant.

The dual-camera setup means concatenating observations before the encoder - straightforward but definitely not free computationally.

## Numbers

| Config | Success rate | Compute (A100-hrs) | Occlusion handling |
|--------|--------------|-------------------|-------------------|
| Wrist only | 71% | 18 | Poor, fails when hand blocks target |
| Overhead only | 64% | 18 | Good, but lacks manipulation detail |
| Both | 78% | 29 | Excellent |

Wrist-only is faster and competitive on simple reaches, but completely falls apart when the gripper occludes the target object. Makes sense - it's trained on mostly unobstructed views. Overhead alone struggles with fine manipulation because the spatial resolution is just not there for millimetre-level adjustments.

The combined model sits in [[Results table v3]], though I need to double-check seed 3 - looks like an outlier at 81%. Both-camera is expensive: 1.6x compute vs single camera, which matters given [[Compute budget]]. That's roughly one extra full training run per experiment.

## Thoughts

The occlusion failure on wrist-only is annoying because it's such a fundamental limitation. Real robots can't avoid occluding their own view sometimes. Either need to train on occluded data explicitly (more expensive) or accept that single-viewpoint models are inherently limited.

The compute cost is real but probably justified here - 78% vs 71% is meaningful for a manipulation task, and 1.6x isn't catastrophic if we're strategic about when we use both cameras. Could try selective fusion instead: overhead for planning, wrist for refinement? That's a separate experiment though.

Worth noting the overhead-only result is worse than expected. Maybe the gripper needs to be in frame for good learning, or there's information about hand pose we're not encoding separately.
