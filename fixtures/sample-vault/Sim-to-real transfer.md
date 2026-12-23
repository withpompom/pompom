---
id: s2r4cd
aliases: [sim2real]
tags: [research/robotics]
---

# Sim-to-real transfer

Training a policy in simulation and running it on a real robot. The gap between the two is the whole problem.

> [!note] The reality gap
> Friction, latency, sensor noise and lighting never match the simulator exactly. A policy that exploits the simulator's quirks fails on hardware.

## Tricks that help

1. **Domain randomisation.** Vary masses, friction and textures so widely in simulation that the real world looks like one more sample.
2. **System identification.** Measure the real robot and tune the simulator to match.
3. **A learned simulator.** Replace the hand-built physics with a world model, as defined here:

![[World models#^def]]

## Notes from the robot arm

On the arm in [[Projects/Robot arm build]], the thumb slipped on every grasp until we halved the fingertip friction in simulation. ^grip-friction
