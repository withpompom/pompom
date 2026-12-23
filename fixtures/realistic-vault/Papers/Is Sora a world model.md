---
tags:
  - paper
  - research/world-models
authors: Brooks et al.
year: 2024
venue: OpenAI report
read: 2024-03-14
---

# Is Sora a world model

## What the report says

Sora generates realistic video conditioned on text prompts and initial frames. The technical report emphasizes visual fidelity and temporal coherence. They train on massive internet video, use a diffusion transformer, and show it generalizes to novel compositions and longer sequences. The claim is implicit: a model that predicts high-quality future frames must understand physics.

> "The model can generate videos of complex scenes with multiple objects, correct interactions, and reasonable physics"

The report doesn't frame this as control research, but the framing matters. They're solving a different problem than we are.

## Physics failures

The gap between visual realism and usable dynamics for control is the whole issue. Sora can hallucinate plausible-looking futures that violate physics in ways humans would notice in manipulation tasks. A gripper that looks right but applies forces incorrectly is useless.

[[LeCun path paper]] argues for structured world models with separate physics and rendering modules. I think he's right here, even if the paper is more position than proof. Sora is end-to-end diffusion: everything is learned jointly, so there's no guarantee physical invariants are captured separately from visual details.

Compare [[Genie|genie]] - much lower visual quality, but it learns latent action semantics. Or [[Visual Foresight|visual Foresight]], which used video prediction + MPC for pushing. Both constrained the learning problem. Sora doesn't.

> [!warning]
> High FVD (Fréchet Video Distance) correlates weakly with control success. We showed [[FVD is not enough]] - two models with identical FVD differed by 20 points in planning accuracy. Sora optimizes for visual metrics.

## My position

Sora is impressive as a generative model. But calling it a world model confuses the issue. It's a learned texture engine conditioned on plausible motion. For robot learning, we need something you can differentiate through, something with actual physical constraints. Not yet there.

#paper
