---
id: 8mpryzmseb
tags:
  - project/gripper
---

## Classics

Need to revisit the fundamentals. Ilievski et al.'s PneuNets are still the reference for low-pressure pneumatic bending - moulding channels in silicone, simple, scalable. [[Pneunets#What it can lift]] is useful for understanding load capacity, though the cycle time issue is real. Fibre-reinforced actuators (Marchese et al., McKibben variants) give better force but more complex fabrication. [[Soft grippers review 软体抓手]] has good comparison of actuation types - we settled on pneumatic for the tradeoff between control and simplicity.

[[Bellows vs fin ray]] already mapped out the geometry choice. Bellows geometry it is for v3, despite the casting headaches.

## Recent

- [x] She et al. 2023 on distributed tactile sensing - arrays of soft capacitive sensors embedded in silicone. Relevant for grip feedback.
- [ ] Martinez et al. 2024, parallel finger actuation with individual pressure control. Check if feasible for the gripper design.
- [ ] Kerzel et al. on proprioceptive sensing in soft actuators - could help with closed-loop control without external cameras.

The tactile papers are the main gap right now. Need better feedback than just camera vision if we want robust manipulation.

## To skim

Some papers on hybrid rigid-soft designs and electroadhesion grippers - probably not our path, but worth knowing what's out there. Jamming grippers are interesting but the granular material maintenance is annoying. Tendon-driven systems give good precision but we'd lose the compliance advantage.

Okafor mentioned a preprint on real-time model predictive control for soft grippers - should look for that. Ask Wei if he's seen anything relevant from the Shanghai lab.
