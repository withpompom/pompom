---
id: h0v11ccpcd
tags:
  - paper
  - research/robot-learning/soft-robots
authors: "Ilievski, Mazzeo, Shepherd, Chen, Whitesides"
year: 2011
venue: Angew. Chem.
read: 2023-09-06
---

Ilievski et al.'s pneumatic networks (PneuNets) are the obvious starting point for soft grippers. Simple concept: cast air channels in silicone, apply low pressure (20-30 kPa usually), fingers bend. Much better than rigid actuators for handling delicate stuff.

## Design

The paper shows how to mould the channels - layers of silicone cast around a sacrificial mould, then you cure and remove the mould. They use thin elastomer membranes on one side so it bends predictably under pressure. The whole thing is elegant in theory. Compared to [[Soft grippers review 软体抓手]], PneuNets sit in the middle: simpler than tendon-driven systems, more controlled than [[颗粒阻塞抓手]], but you're committed to pneumatics. Much better for precision than jamming grippers if you need repeatability.

## What it can lift

Depends entirely on the finger geometry and material stiffness. Ilievski's original design lifts maybe 100-200g per finger with the right profile - they tested on various objects. The force scales with chamber depth and pressure, but you hit diminishing returns fast. Working pressure range is narrow; go above 35-40 kPa and you risk rupture or unstable buckling. The bending radius is predictable enough for [[Rus and Tolley soft robots]] type modelling, though real silicone creep makes closed-loop control necessary if you care about accuracy.

## Practical headaches

Everyone glosses over this. Cycle time is slow - inflation takes time, deflation takes time, and you need damping or the fingers oscillate like mad. We're seeing 2-3 second cycle times for a full grab-release cycle, which is useless for real manipulation.

Leaks are constant. I've got [[Leak at finger base]] which is frustrating - the tube connection is terrible. Silicone also creeps under sustained pressure, so long holds degrade. You need to actively re-inflate partway through a grasp.

The real issue nobody mentions: sensing. You get proprioception from pressure transducers only, nothing about contact or slip. That's the gap I want to address with [[Soft robot proprioception]]. PneuNets work, but they're not smart yet.
