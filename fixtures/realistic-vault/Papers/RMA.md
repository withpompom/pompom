---
id: hwcsc25b2v
tags:
  - paper
  - research/robot-learning
authors: "Kumar, Fu, Pathak, Malik"
year: 2021
venue: RSS
read: 2024-01-30
---

# RMA

## Two-phase training

Read the RMA paper (Loquercio et al., 2021) again after Okafor suggested it for the gripper problem. The core idea is cleanly split: a teacher policy trained in simulation with access to all ground truth state (full proprioception, contact forces, object properties), then a student adaptation module that learns to infer hidden state from only what the real robot can sense.

Phase 1: train teacher in sim with privileged info. It sees everything - joint angles, velocities, ground reaction forces, terrain properties, friction coefficients. Learns a good control policy.

Phase 2: train adaptation module end-to-end on the same task, but the student policy only gets observations the real robot actually has (IMU, encoders, some contact sensors). The adaptation module is a small RNN that runs alongside the student policy and predicts the missing privileged information - terrain properties, dynamic friction, etc. The student policy is trained to trust the adapter's predictions.

The genius part: during sim training, you deliberately add noise and randomization so the adapter learns to work with noisy, incomplete signals. Then it transfers to real hardware because the adaptation happens online, continuously, during task execution.

- [x] reread phase 1 and 2 carefully
- [x] check their network architecture details
- [ ] understand the loss function weighting between adapter and policy

## Extrinsics vector

They construct an "extrinsics vector" - a set of variables that characterize the task/environment but aren't part of the policy's direct observation. For quadrupeds: terrain friction, stiffness, slope, material (grass vs concrete). The teacher sees all of this. The student doesn't, but its adaptation module tries to estimate it from proprioceptive and contact signatures.

In the gripper case, the analogy is: object stiffness, surface texture, geometry (flat vs curved). Our soft gripper can't directly measure these. We have:
- Finger positions (encoders or visual)
- Finger contact binary (maybe? need to check hardware)
- Deformation of the silicone (harder to measure directly)
- Motor currents

The extrinsics vector should encode stiffness primarily, maybe friction coefficient of the object surface. The adaptation module would be a small RNN that observes force/deformation signatures and predicts "this object is ~50 kPa stiffness" or "high friction" and feeds that to the control policy, which then adjusts finger pressure and speed.

## Why it feels relevant

Most soft gripper work treats grasping as open-loop or PID feedback on position. RMA suggests: learn an adaptive policy that infers object properties online and adjusts. This is more like what humans do - you squeeze a tomato once, feel the resistance, and adjust immediately.

[[Domain randomization]] and [[Dactyl 灵巧手]] both rely on massive simulation + randomization to work, but they don't explicitly separate privileged and unprivileged info. RMA does. This separation feels cleaner for transfer because the adaptation module is trained to be robust to incomplete info from the start.

The [[Soft grippers review 软体抓手|soft grippers review 软体抓手]] surveyed actuators and designs but didn't touch on adaptive control. Pneumatic and tendon-driven grippers are nonlinear and have hysteresis - exactly the kind of thing an RNN adapter could learn to predict.

> [!note]
> The key difference from standard domain randomization: we're not just randomizing simulator parameters and hoping sim2real works. We're explicitly training a module that learns to infer the simulator's "hidden" parameters from real sensor data. Much more elegant.

## What breaks for soft hardware

Several complications for our gripper specifically:

1. **Sensor poverty**: Legged robots have IMU, joint encoders, ground contact. Our gripper has finger encoders and... that's mostly it. We'd need to add a load cell or strain gauge to each finger to measure forces, or do something with images of the silicone deformation. This is annoying.

2. **Deformation vs control**: The gripper's softness means the mapping from motor command to actual finger position is delayed and nonlinear. The adaptation module would need to learn this dynamics, not just object properties. More state to infer.

3. **Variability in the gripper itself**: Manufacturing soft silicone grippers is not precise. Two "identical" fingers have different stiffness, leak rates, hysteresis. The extrinsics vector might need to include gripper properties, not just object properties. This breaks the clean sim2real assumption.

4. **Simulation of soft contact**: RMA uses a reasonably accurate contact model (Gazebo or similar). Simulating soft finger-object contact accurately is harder. The deformation is 3D, we'd need FEA or a neural implicit model. Adds simulation cost and error.

- [ ] check if we have force sensors available, or can add them cheaply
- [x] ask Tom if his gripper CAD includes stiffness variation
- [ ] explore whether vision-based deformation sensing is feasible (Fuji might work for close-up?)

## Next steps

1. Set up a simple sim for the gripper in PyBullet or MuJoCo with variable object stiffness. Rigid objects only at first.

2. Train a teacher policy with ground truth object stiffness in observation. Task: grasp and lift without crushing (minimize deformation while maintaining grasp).

3. Build the adaptation RNN. Inputs: finger positions over time, motor currents, maybe one load cell signal if we add it. Outputs: predicted object stiffness.

4. Train student + adapter jointly, with randomization on object stiffness during sim training.

5. Test on real gripper with objects of known stiffness (foam, silicone, rubber). Compare to a baseline (fixed policy).

This will take time. Need to talk to Wei about simulation, and with Marta about sensor availability. Also revisit [[Sim2real reading list]] - there must be other soft manipulation papers using adaptive control that I've missed.
