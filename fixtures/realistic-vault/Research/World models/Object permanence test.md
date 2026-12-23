---
tags:
  - idea
  - research/world-models
status: draft
---

## Test design

Simple diagnostic for latent world models: occlude the target object with the gripper arm for k frames (typically 8-16), then release. Does the model predict the object reappears in the correct pose?

Record the latent state before occlusion, freeze it through the occluded window, then sample rollouts from frame k onwards. Compare predicted pose trajectory to ground truth (mocap or segmentation). Can measure as L2 error on (x, y, z, rotation) or as success/failure - does it reappear within 5cm of true location?

The point isn't realism of the rollout; it's whether the model maintains a persistent representation. If it just memorises pixel patterns it'll fail badly - the object should be invisible but 'remembered'. Soft grippers especially: occlusion is genuinely ambiguous, so this catches whether we're doing object tracking or learned persistence.

![[Attachments/loss-curve.png]]

- [ ] implement occluder mask module
- [x] collect occlusion sequences (10 trials, varied k)
- [ ] baseline with frozen latent vs. unfrozen

## Expected failure

Early models will probably predict the object stays under the arm, or drifts. Seen this a lot with pixel-space VAEs - they just blur through the occlusion. With our Dreamer-style architecture the latent should be more robust, but if the training doesn't emphasise temporal consistency we'll get object 'teleportation' artefacts at release.

Also: gripper orientation matters. If we don't supervise grasp state properly the model might forget *how* it's holding the thing.

## Where it fits in the eval

This is a narrower diagnostic than the full [[Eval protocol draft|eval protocol draft]] - not a planning benchmark, just latent quality. Sits alongside the [[评测指标]] as a qualitative check for object permanence before we even test rollout error at 32 steps.

Should run it early and often. When Priya's experimenting with different latent dimensions this catches whether we've lost temporal grounding. Tom's been asking about contact prediction; occlusion test is related - both need the model to 'know' about unseen state.
