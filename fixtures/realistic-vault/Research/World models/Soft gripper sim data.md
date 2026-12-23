---
id: pgrrmeb6ga
status: active
project: Soft gripper
---

# Soft gripper sim data

#research #research/world-models

## Current dataset

Got 40k transitions from MuJoCo now. Using a basic finger model - rigid links with ball joints, not trying to simulate actual silicone deformation. Sequences are 50-100 steps, mix of pick-and-place and grasp stability holds. Camera views from three angles, proprioceptive state vectors for joint angles and pressures (fake pressure data for now).

Model trains okay on this. Reconstruction loss plateaus around step 20, which is expected given how crude the finger model is. The latent space clusters by task type reasonably well. But the model learns to predict averages through contact events - the gripper "phases through" objects instead of compressing around them. This is the main problem.

- [x] Generate initial 40k transitions
- [x] Baseline world model training
- [ ] Data augmentation with domain randomization

## Gaps

The sim doesn't capture what matters for a soft gripper: deformation, contact dynamics, the finger conforming to object shape. We're fudging it with rigid approximations. For real hardware, the gripper behaves completely differently - fingertips compress, wrap, create seal. The dynamics are nonlinear in ways MuJoCo can't represent without actually simulating soft bodies.

Second issue: we have no real data yet. The sim-to-real gap is going to be massive. Need [[Teleop data collection]] to get ground truth, but that's slow and has its own problems.

Also, [[Contact-aware latent]] might help the model not smooth over grasps, but won't solve the fundamental mismatch between simulated and real contact.

## Plan

Short term: keep training on what we have, see if contact loss auxiliary helps. Run ablations on finger stiffness parameters in MuJoCo to bracket the real behavior.

Then commit to real data collection. Start with [[Teleop data collection]] - 50 episodes per day, operator depending on what Priya's schedule allows. Sam has been asking to help with hardware; maybe good test for them.

Long term: read more on [[Sim assets for soft body]]. Honestly probably not worth switching to a real soft body simulator yet - too slow, too much parameter tuning. Better to learn a latent model that's robust to the sim gap.
