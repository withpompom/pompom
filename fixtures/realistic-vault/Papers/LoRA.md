---
tags:
  - paper
  - research/robot-learning
authors: Hu et al.
year: 2021
venue: ICLR 2022
read: 2025-03-20
---

# LoRA

低秩适配 freezes base weights, only trains rank-8 updates - memory efficient. Plan: use for fine-tuning [[OpenVLA]] on single GPU instead of full weights. Should be practical for our gripper project without needing bigger hardware.
