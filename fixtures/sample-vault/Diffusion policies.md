---
id: dp5ef1
tags: [research/robotics, research/world-models]
related: ["[[Sim-to-real transfer]]", "[[World models]]"]
---

# Diffusion policies

A policy that generates a short sequence of actions by denoising, the same way image diffusion models generate pictures.

## Why it works for robots

Predicting a whole chunk of actions at once avoids the jitter of choosing one action per step, and the denoising process copes well with several equally good ways to do a task, such as reaching round an obstacle from the left or the right.

## Compared with world models

A diffusion policy learns *what to do* directly. A world model learns *what will happen* and leaves the choosing to a planner. They combine well: a world model can score the action chunks a diffusion policy proposes.

Clipped background is in [[Inbox/Clip - Denoising action chunks]].
