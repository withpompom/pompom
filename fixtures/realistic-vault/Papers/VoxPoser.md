---
id: hf43mgbn7x
tags:
  - paper
  - research/robot-learning
authors: Huang et al.
year: 2023
venue: CoRL
read: 2025-03-09
---

# VoxPoser

LLM + VLM compose 3D value maps for zero-shot manipulation. Clever idea - ground language in voxel space - but assumes rigid-body planner underneath, which is a big assumption. Related to [[Code as Policies]] (LLM writes control code, but breaks on contact-rich tasks) and [[SayCan]] (LLM proposes skills grounded by learned value functions). The voxel grounding is interesting for soft gripper work though; might be worth thinking about how to adapt it for force-aware behaviour. #paper
