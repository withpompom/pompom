---
tags:
  - inbox
---

# Reading list robotics

## World models

Been going through the visual world model papers more systematically now. The appeal is obvious - if the robot learns what the world looks like after an action, it can plan without constant real-time feedback. Trouble is most work trains on clean sim or very constrained real data.

[[Dreamer v3 notes]] - the fixed hyperparameter thing is interesting. If it actually generalizes across tasks without tuning, that's huge for us. Need to check whether it works for manipulation where contact dynamics matter. The symlog predictions are clever for handling both small and large state changes. Might steal that for the gripper work.

- [ ] Try symlog loss on tactile + vision fusion
- [x] Read Dreamer v3 paper itself

The Pathak et al. curiosity-driven learning papers are on the list but feel less relevant now - we have enough data that curiosity isn't the bottleneck, it's making sense of contact. More interested in the recent stuff on learning from demonstrations + model learning jointly. Nagabandi's model-based RL work from years back is dated but the basic pipeline still holds.

Also want to look at what works for long-horizon tasks. Most papers are 5-10 step horizons. The gripper project needs to handle sequences like "grasp, lift, rotate, place" which is more like 20-30 steps with real contact transitions. That's where the model usually falls apart.

## Tactile sensing

This is where I'm least confident in what we're doing. Mostly using simple load cells so far, which is fine for force but tells you nothing about slip or contact location. 

[[Contact-rich manipulation survey]] has a good taxonomy of when you need tactile feedback versus when vision is enough. The key point is that contact-rich tasks (pushing, in-hand manipulation) need it, but most gripper papers just use vision + force. Makes sense they fail at precision grasps.

Looking at the GelSight work - the optical tactile sensors are becoming accessible. The images are rich but processing them is another neural network on top, adds latency. Wondering whether we could use a pretrained vision model as the feature extractor rather than training from scratch on fake gel data. Seems obvious but haven't seen it done well.

- [ ] Check if we can borrow encoders from vision models for GelSight
- [ ] Email Priya about whether she knows anyone using optical tactile on soft hands

Slip detection is crucial and most force-based methods are rubbish at it. The high-frequency stuff from Fishel and others works but needs careful tuning per gripper design. Our soft actuators will compress and dampen signals differently, so can't just port existing methods.

There's a whole thread on distributed tactile sensing - arrays of small sensors rather than one per finger. More robust but way more data to handle. Probably overkill for a three-finger gripper but worth understanding.

> "The gripper is blind until it can feel" - Okafor said this three years ago and I still haven't built a decent tactile pipeline. Getting frustrated.

## Soft robotics

The soft gripper project is moving slowly. Two approaches that keep coming up:

[[Pneumatic vs tendon actuation]] - I've been going in circles on this. Pneumatic is simpler mechanically, easier to make compliant, but the control is nonlinear hell. Tendon-driven is faster and more precise but adds cable routing complexity and friction. Leaning tendon now, especially if we can use the motor feedback as implicit proprioception.

- [x] Make spreadsheet comparing gripper designs (speed, payload, compliance, controllability)
- [ ] Prototype finger segment with 1DOF tendon

Looked at the Soft Robotics Toolkit papers again. Their silicone fingers are beautiful and the fabrication is well-documented, but they're slow (500ms to close) and don't give you much force feedback. We need faster and stiffer for manipulation. Maybe hybrid - soft pads for compliance but rigid skeleton for speed.

Material science is the limiting factor right now. Need silicones or other elastomers that are both compliant (to avoid damaging objects) and have high damping (to reduce oscillation). Most commercial stuff is one or the other. Tom's been experimenting with carbon-loaded silicones which might help.

The contact modeling for soft bodies is also messy. Standard rigid contact assumptions break down when your gripper deforms 10mm under load. Morales' papers on this are good but mostly sim-to-sim. Haven't found good real contact models for soft hands yet.

## Maybe later

Grasp stability theory - Salisbury and others. Foundational but the math assumes rigid bodies and point contacts. Not sure how it applies when the hand itself is deforming. Might be a rabbit hole.

Reinforcement learning for manipulation is everywhere now but still mostly on relatively simple tasks or in sim. The reward engineering is usually brittle. Interested in whether we can combine model learning + RL without the RL part breaking everything.

Also want to read more on in-hand manipulation and dexterous control, but honestly that feels like phase 2. First need a gripper that can reliably grasp and lift without dropping things.
