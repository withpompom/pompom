---
id: vhrxsjmt5y
tags:
  - paper
  - research/world-models
authors: Hafner et al.
year: 2022
venue: NeurIPS
read: 2024-02-11
---

## Idea

Director (Hafner et al.) learns a hierarchical policy: a manager sets goals in the latent space of a world model, and a worker tries to reach them. Built on Dreamer-style imagination - the manager and worker both plan by backpropagating through learned dynamics. The manager is trained on a longer horizon to set achievable subgoals; the worker gets shorter horizons to actually execute. Elegantly decouples goal-setting from execution.

## What I liked

The hierarchy is genuinely useful, not just for scaling but conceptually. The manager doesn't need to figure out low-level control; it only needs to propose reasonable latent states the world model says are reachable. And because everything lives in the learnt latent space (like [[DreamerV3#To reread]]), you avoid reward engineering at both levels - the manager's objective is just "set goals the worker can reach" and the worker's is "reach the goal".

The experiments show it learns things like stacking and multi-step manipulation, which is not trivial. The ablations are solid. And the framing connects nicely to how [[Dreamer v1#和 PlaNet 的区别]] uses imagination (想象) - here you're imagining not just what happens, but what *subgoals* should look like.

## Doubts

Not sure the overhead is worth it if the task is relatively simple. For our gripper work, are we even at the regime where subgoals help? Also: the manager is still learning from the world model's fantasies, so if the model is wrong about what's reachable in reality, the whole thing breaks down. They don't discuss this much.

Sample efficiency also feels glossed over. How much imagined data do you need before the manager's goals are actually useful to the worker?

## Gripper relevance

Could be useful if we're doing complex multi-step manipulation - like grasping, repositioning, release sequencing. The manager could learn "where should I aim the gripper next" without micromanaging fingers. But we'd need a good world model first, and right now our latent space is still quite noisy on real gripper video.

Worth revisiting once we have cleaner reconstructions.
