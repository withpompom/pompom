---
id: 8v0pxmgvbf
tags:
  - idea
  - research/world-models/latent
status: draft
project: Soft gripper
---

## Idea

Right now the latent just... absorbs everything about gripper state. We hope the model figures out what matters. But the soft fingers are deforming in pretty specific ways - the bend depends on contact force and object geometry - and the model might just smooth over it or use it inconsistently across different grasps.

What if we make it explicit? Give the world model a direct measurement or estimate of finger deformation as a low-dimensional variable in the latent. Bend angles for each finger, maybe curvature. Force it to model this properly rather than hiding it in some tangled combination of features.

This connects to [[Contact-aware latent]] - if we know when and how much the fingers deform, we're already partway to knowing when contact happens. But here we're going the other direction: using deformation as a structural component, not an auxiliary signal.

> [!note]
> The challenge is that deformation tells us something real about what's happening in the world, but only if we measure it consistently.

## How to get labels

The obvious path: use the pressure sensors in the fingers. We have readings from [[Tactile in the world model]], though that work flagged the drift problem. For training, we could also run offline and annotate key frames manually - joint angles + visual inspection of finger bend. Expensive but clean ground truth on a subset.

Or use [[Bend angle model]] - Priya was working on this, a physical model relating pressure and contact stiffness to actual curvature. It's not perfect (breaks down at high deformation), but it's a prior we can refine.

## Risk

If deformation is just noise in the gripper mechanism - manufacturing variance, hysteresis - we're building the latent around something unstable. The model will memorize sensor quirks instead of learning generalizable control.

And if the measurement drifts or fails, the whole latent space becomes unreliable. We'd be more brittle than a learned latent that happened to find deformation on its own.

Need to validate that bend angle actually predicts grasp success better than the baseline before committing to this architecture.

#idea
