---
id: tp3rst
tags: [research/world-models, project]
---

# Training pipeline

How data flows from the robot to a trained world model.

```mermaid
flowchart LR
  A[Robot logs] --> B[Clean and segment]
  B --> C[Encode to latents]
  C --> D[Train dynamics model]
  D --> E{Good enough?}
  E -- yes --> F[Plan with MPC]
  E -- no --> B
```

The step most likely to go wrong is segmentation: an episode cut in the wrong place teaches the model that objects teleport.
