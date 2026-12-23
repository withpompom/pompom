---
tags:
  - clip
  - clip/paper
source: "https://arxiv.org/abs/2112.09210"
clipped: 2024-03-30
---

## Summary

Clipped from Zeng et al. (2023) and related work on contact-rich manipulation. The core insight: most real-world grasping and in-hand manipulation rely heavily on contact dynamics, not just geometry. A gripper needs to either learn contact mechanics or encode it explicitly. Our soft gripper project sits at this intersection - we want the hand to be compliant enough that contacts are informative, stiff enough that we can control them.

Two broad approaches dominate: model-based (physics simulators, analytical contact models) and model-free (end-to-end learning from pixels or proprioception). Neither is complete. Model-based methods scale poorly when contact geometry is irregular or unknown. Model-free methods need huge amounts of data and generalize unpredictably.

The literature I'm tracking suggests world models offer a middle path - learn compact latent representations of contact and object state from interaction. [[Reading list robotics]] has the papers I'm working through.

## Model-based vs model-free

Model-based approaches encode contact as a constraint problem: friction cones, contact Jacobians, wrench closure. Clean mathematics, but:
- Requires accurate object geometry and friction coefficients
- Contact discontinuities (making/breaking) are numerically messy
- Scales poorly to high-DoF hands

Model-free (reinforcement learning, imitation) sidesteps the physics entirely:
- Works with real robots without simulators
- Generalizes better to novel objects than rigid planners
- Needs 10^5-10^6 environment steps per task
- Black box: hard to debug or transfer

> Recent work (Mahler, Kaehler; Bauza et al.) shows that soft contacts actually help model-free methods because the gripper's compliance makes contact states more observable and less chaotic.

The middle ground is learned world models: train a latent-space forward model on interaction data, then use it for planning or policy learning. This lets you:
- Learn contact dynamics without hand-coding them
- Reuse the model across tasks
- Still run on a small amount of real robot data if you combine sim pre-training

I think this is where our soft gripper work should focus. Soft materials are forgiving; contact modes are richer but more predictable than hard finger impacts.

## Soft hands

Soft hands (pneumatic or tendon-driven) have contact-rich advantages:

**Observability**: Large contact patches mean deformation and slip are coupled to hand state. You can infer object properties from how the hand deforms, without expensive tactile sensors (though we should add some).

**Robustness**: Compliance absorbs impact and uncertainty. Hard-finger methods fail catastrophically on small geometry errors; soft fingers gracefully degrade.

**Model learning**: Soft contact dynamics are smoother and more repeatable than hard impacts. The contact state evolves continuously, not discontinuously. This should make it easier to learn predictive models.

Trade-offs: soft hands are slower, have lower peak forces, are harder to control precisely. [[Pneumatic vs tendon actuation]] is where I'm tracking our design decisions.

- [x] Reviewed Bicchi & Tonietti (2004) on soft robotics in manipulation
- [x] Tested air cushion vs spring-based compliance
- [ ] Benchmark gripper on YCB objects with learned model

The question for us: can we learn a world model from 500-1000 real grasps that transfers to novel objects? Initial sims suggest yes, but we need to validate the assumptions about contact smoothness.

## Open questions

1. **Tactile feedback**: Do we need distributed pressure sensors? Or is hand deformation enough? Our camera + visual markers approach is cheaper but adds latency.

2. **Sim-to-real gap**: Soft material properties vary with temperature, age, and manufacturing. How much does the learned model degrade when deployed? We might need online adaptation.

3. **Multi-contact stability**: In-hand manipulation requires maintaining multiple stable contacts. Current models don't capture this well. Do soft hands make it easier or harder?

4. **Data efficiency**: Can we pre-train on physics simulators (even if imperfect) and finetune on real data? Or does the sim bias the learned representation too much?

5. **Generalization**: Our model trained on cylindrical and cuboid objects - does it work on deformable objects (cloth, bags)? On partially occluded objects?

## For the lit review

- [ ] Add Nagabandi et al. on learning models for control
- [ ] Bauza et al. on tactile learning
- [ ] Check if Okafor group has unpublished soft contact data I can use
- [ ] Contact with Priya about her tactile sim work
- [ ] Grab preprints from latest ICRA/IROS contact-rich tracks

Worth noting: contact-rich manipulation papers cluster around three venues (CoRL, ICRA manipulation workshop, RA-L). The sim-based work is sparse; most teams test on real hardware early. This is annoying (reproducibility) but also means there's space for a careful sim study.
