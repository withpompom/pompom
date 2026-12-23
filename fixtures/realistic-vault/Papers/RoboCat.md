---
tags:
  - paper
  - research/robot-learning
authors: Bousmalis et al.
year: 2023
venue: TMLR
read: 2025-03-06
---

## Summary

RoboCat is DeepMind's attempt at a self-improving multi-embodiment agent built on [[Gato]]. The core idea: start with a foundation model, fine-tune it on 100-1000 demonstrations for a new task, then use the fine-tuned model to generate synthetic data that gets mixed back into training. It's meant to bootstrap performance on new robots and tasks without collecting endless real data. The architecture sits between the generalist approach of [[Gato]] and the data-intensive [[RT-1]], though the paper doesn't clearly explain how it differs from standard behavioral cloning plus synthetic augmentation.

## Self-improvement loop

The self-improvement cycle works like this: collect small demo set on new embodiment or task, fine-tune the model, rollout trajectories from the fine-tuned policy, filter the rollouts (they use some scoring heuristic), add to training data, retrain. In principle, each cycle pushes performance higher. They show results on 4 tasks across different robot morphologies. Performance does improve over iterations, and they claim the model generalizes to new embodiments it hasn't seen. The parallel to [[Open X-Embodiment]] is obvious but they don't position themselves as contributing to pooled datasets the way that project does.

## Doubts

My main question: how much of the improvement is genuine? When you fine-tune on 100 demos then generate your own data, how do you know the synthetic rollouts are actually correct? Their filtering is heuristic-based, not learned verification. Feels like you could easily reinforce mistakes. They don't show failure cases or discuss distribution shift from the synthetic data. Also, 100-1000 demos is still a lot of real data collection per task. For our soft gripper work, I'd want to see this tested on manipulation tasks with higher dimensional action spaces and contact-rich dynamics. Could work well for reaching tasks but I'm skeptical about generalization to contact. Should read more carefully and check their actual results on contact-heavy tasks.
