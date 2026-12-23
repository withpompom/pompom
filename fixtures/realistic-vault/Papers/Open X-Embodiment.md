---
authors: Open X-Embodiment Collaboration
year: 2024
venue: ICRA
read: 2024-11-25
---

# Open X-Embodiment

## Summary

Paper pooling data from 22 robots across 21 institutions. The key result: training on this heterogeneous dataset gives RT-1-X a 50% improvement over single-robot policies. The point is obvious in retrospect but needed doing - embodiment diversity helps generalization, similar to how [[RT-2]] benefits from scale, though that one's doing action tokenization which feels different. Compared to [[Octo]] (diffusion-based generalist) and [[OpenVLA]] (the 7B model that actually beats RT-2-X), this is more about the dataset contribution than a new architecture. Still, the gripper work seems relevant here.

#paper #research/robot-learning

## Numbers

| Metric | Value |
|--------|-------|
| Robots in pool | 22 |
| Institutions | 21 |
| RT-1-X improvement | ~50% |
| Tasks covered | 150+ |
| Total demos | ~150k |

The 50% is over single-robot baseline. Diminishing returns after ~10 robots but plateau isn't sharp. Interesting that smaller datasets (1-2k demos per robot) still help when pooled.

## Should we contribute

- [x] Talk to Okafor about this
- [ ] Check if our gripper data fits their schema
- [ ] Calculate what we have in terms of episodes/tasks

We should. Our soft gripper is genuinely different morphology from the arms in their dataset - that's exactly the diversity they want. Gripper manipulation tasks (grasping, in-hand reorientation) aren't well represented. Wei's been collecting decent teleop data anyway. The paper makes the case that we're leaving performance on the table by not sharing.

Concern: data governance. Need to check what the licence looks like and whether we're comfortable with redistribution.

- [ ] Review Open X governance docs

## Data format

They use HDF5 episodes with standardised keys. We've got raw rosbag files and hand-coded trajectory CSVs. [[Dataset format conversion]] has the conversion snippets - we wrote those a few months back. Main issue was timestamp alignment between cameras and gripper state, which bit us before.

- [x] Dust off conversion code
- [ ] Check if state estimation is good enough for their eval protocol

The format work is boring but necessary.
