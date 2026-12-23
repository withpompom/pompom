---
tags:
  - paper
authors: Ouyang et al.
year: 2022
venue: NeurIPS
read: 2023-12-02
---

# InstructGPT

## Pipeline

The paper walks through three stages: supervised fine-tuning (SFT) on high-quality demonstrations, training a reward model on human preference rankings, then policy optimization with [[PPO]] to maximize the reward signal. Clean and sensible. SFT alone gets you halfway there - the model learns to follow instructions at all. The reward model is the real move: labelers rank outputs, you fit a neural net to predict which humans prefer, then use that as a dense signal for RL. It's not rocket science but it's effective. They're scaling human feedback as a training signal rather than just a one-time supervision source.

## Result I did not expect

1.3B InstructGPT outperforms 175B [[GPT-3 few-shot]] on preference ratings from real humans. I spent ten minutes re-reading this because it felt wrong. The gap in raw capability is enormous - [[GPT-3 few-shot]] can do in-context learning feats that smaller models cannot touch. But preference is not capability; it's alignment. A tiny model trained to produce what humans want beats a giant one that spits out whatever's on the internet. Says something about how crude the original [[GPT-3 few-shot]] scaling was at actually serving users.

## Robotics angle

This connects to something I've been thinking about with the gripper work and Wei's skill learning. We talk about [[SayCan]] - using an LLM to propose skills and grounding them with learned value functions. But the preference ranking idea is underused in robotics. We have humans labeling trajectories as "good" or "bad" all the time, in simulation and real rollouts. Why not train a proper reward model on that? Especially for manipulation where the task is context-dependent and subjective (does the grasp *look* stable, *feel* stable, work reliably?). Could be cleaner than trying to write reward functions by hand or doing imitation learning with small datasets. Mention this to Priya - might be a side project for Tom.
