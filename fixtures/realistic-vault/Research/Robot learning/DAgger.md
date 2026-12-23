---
tags:
  - research/robot-learning
---

DAgger keeps requiring the expert to be there live, relabeling trajectories as the policy drifts. Nightmare on the real arm - can't just pause and ask someone to fix it mid-run. This is why [[Behaviour cloning compounding error#What helps]] matters: you need to catch the distribution shift early before it explodes, but that means constant human attention. Tom's peg rollouts showed how fast things fall apart without it.
