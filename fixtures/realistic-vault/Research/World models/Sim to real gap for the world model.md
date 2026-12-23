---
id: m9yy03p73c
status: active
project: Soft gripper
---

The gap between simulation and real world is wider than I thought. 82% success in MuJoCo, 51% on the real gripper. That's not noise - that's something fundamental we're missing in the model.

## The gap

We trained the world model on [[Soft gripper sim data]] - 40k transitions from MuJoCo with a basic finger compliance model. The policy learned fine. In rollouts it can predict 32 steps ahead reasonably well, loss plateaus around 0.015. Then we deployed it on the real Robotiq hand and it falls apart.

The grasp task is simple: pick up objects from a bin, place them in a bowl. In sim the gripper learns where to approach from, how much force to apply, when to lift. On real hardware the same policy:
- Overshoots on approach
- Grips too hard or not hard enough
- Loses objects mid-lift
- Sometimes closes on air

I've been going through [[2026-07-16 Sim-to-real sync]] and the error decomposition is sobering. We broke it down across 20 trials per condition. Some of this is known from the literature but seeing it in our own data is different.

## Visual differences

The camera is our main input. Sim rendered at 480x640, nicely lit. Real gripper has a Realsense on the wrist that sees:

- **Texture and reflection**: Sim fingers are matte grey. Real silicone is shiny, catches light differently, refracts weirdly. The model sees a different surface geometry almost.
- **Lighting variation**: Depending on hand orientation and the bin position, shadows shift. Sim has fixed overhead lighting. On real hardware we get glint off the silicone, shadows under objects. The CNN sees very different features.
- **Depth vs RGB**: We're using RGB-D but the depth channel is noisier than the renders, especially at occlusion boundaries and on reflective materials.
- **Camera latency**: This is the worst part. [[Camera latency]] - the wrist camera lags the joint state by about 80 ms. The model was trained on synchronous data, so it's learning to predict the next state from a frame that's actually 80 ms old. That's brutal for dynamics. We need to shift frames when building the dataset or the model learns the wrong causal structure.

## Physical differences

Simulation is physics-lite. Real fingers have:

- **Compliance and hysteresis**: The MuJoCo model uses a simple stiffness parameter. Real silicone has nonlinear compliance, some memory. When we apply force, there's creep. When we release, it doesn't snap back instantly. The contact dynamics are much softer.
- **Friction**: We set mu=0.8 in sim, which is generic. Real silicone on real objects has friction that varies wildly - smooth plastic vs textured wood vs metal. We haven't characterized it. The gripper slips in ways the model never saw.
- **Latency in actuation**: Joint commands have ~40 ms lag before finger movement starts. Sim is instantaneous. The policy makes a control decision, but by the time it sees the effect, 120 ms has passed (40 ms actuator + 80 ms camera). It's learning in a different temporal regime.
- **Object variability**: Sim objects are perfect primitives. Real objects have weight distribution we can't measure, slight damage, dust. Grasping a real can of soup is not grasping a cylinder.

There's a table of what we measured:

| Factor | Sim | Real | Effect on success |
|--------|-----|------|------------------|
| Surface friction | 0.8 | 0.4-1.2 (unmeasured) | Slips during lift |
| Camera-joint sync | 0 ms | 80 ms lag | Wrong temporal model |
| Finger compliance | Linear k=500 | Nonlinear, creep | Insufficient force prediction |
| Object friction | Constant | Varies | 15-20% success loss |
| Lighting | Fixed, overhead | Variable, reflections | Feature distribution shift |

## Mitigations

Some things are fixable:

- [x] Measure real friction coefficients, update sim
- [ ] Retrain model with frame-shifted data, accounting for [[Camera latency]]
- [ ] Collect real gripper data to fine-tune or augment training
- [ ] Add domain randomization for friction and compliance during sim training
- [ ] Improve finger model in MuJoCo - maybe use a softer contact model

> [!warning]
> Domain randomization is tempting but we need to be careful. If we randomize friction too much, the model learns a policy that's robust but dumb - maximum force on everything. That fails on fragile objects.

The practical path: collect real data. We have [[Teleop data collection]] planned - 50 episodes per day with an operator, can do maybe two weeks of focused collection. Priya and Tom are working on the calibration script. Wei is helping with the naming scheme so we don't lose track of which gripper state, which objects.

The idea is to gather 5-10k real transitions, retrain the model as a fine-tune, test. If that moves us from 51% to 65-70%, we know the data distribution is the bottleneck. If it doesn't help much, we need to rethink the architecture.

## What I will test first

Priority order:

1. Fix [[Camera latency]] - shift all real frames backward by 80 ms in the dataset, retrain. This is free, high confidence. Predicting the future from old images is broken by design.
2. Characterize real friction - use a tribometer on the lab gripper, run 10 test grasps with known objects, measure slip threshold. Update MuJoCo sim with measured values, retrain.
3. Collect 500-1000 real teleoperated transitions on the same objects the sim saw. If the model fine-tunes well, the issue is mostly distribution shift. If not, the model structure is wrong.

Starting with latency is obvious. The others depend on results.

#research #research/world-models

See also: [[Sim-to-real gap]]
