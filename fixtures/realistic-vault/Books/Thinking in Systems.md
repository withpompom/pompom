---
id: t2at6jhegk
tags:
  - reading/non-fiction
author: Donella H. Meadows
rating: 4
status: read
---

Donella Meadows' *Thinking in Systems* sits on my desk between [[Reading for work#For Wei]] and the lab notebook. It's short, re-readable, and keeps me sane when the gripper project feels like it's spiralling. The core concepts are simple but hard to actually apply.

## Stocks and flows

Everything is stocks or flows. Stocks are the bathtub: the actual amount of silicone, air pressure, sensor data at any moment. Flows are what goes in and out. The problem with most of my early design iterations was treating stocks as infinite or instant - assuming pressure response would be immediate, or that elastomer curing time didn't matter. But stocks have inertia. They accumulate. Understanding this is why [[本周进度]] includes testing valve response times, not just whether the valves theoretically work.

## Leverage points

Meadows lists twelve leverage points. Most of them are governance and information issues - the highest leverage isn't optimizing valve geometry but shifting goals and metrics. When Dr Okafor pushed us to define what "soft" actually means (compliance targets, not just materials), that was higher leverage than ten iterations on finger shape.

> [!tip]
> The really useful ones for project work: information flows (are we actually measuring what matters?), goals (what are we optimizing for - grasping any object or specific tasks?), and rules (what are the actual constraints we're working within, vs. the ones we just assumed?).

## Applied to the gripper project

Right now we're stuck in local optimization. Fingers work better, but better *at what*? Need to clarify the goal with Tom and Priya before we pour more elastomer. The feedback loop is too long - we cure, test, wait a week, see it failed. Could we instrument faster? Could we run simulations of the curing process? That's the leverage point, not tweaking shore hardness for the fifth time.

Also need to check if we're measuring the right stocks. Pressure and position, yes. But what about energy efficiency, or repeatability across manufacturing batches? Those might matter more for actual deployment.

Short book. Worth re-reading quarterly.
