---
authors: Ma et al.
year: 2023
venue: ICLR 2024
read: 2024-03-28
---

# Eureka

## Summary

Eureka paper uses GPT-4 in a loop: reward function → RL training → evaluation → LLM refines reward based on performance. The idea is elegant: let the model write reward code instead of hand-tuning. Results look good on simulation benchmarks (manipulation tasks, locomotion). The write-up is clear and the framing is honest about limitations.

Thing is, the compute cost is brutal. Each iteration needs multiple environment rollouts plus API calls. They don't hide this but also don't dwell on it. For our soft gripper work, where simulation is already slow and reward design is genuinely hard, it's tempting. But I'm sceptical we could afford to run this properly. #paper #research/robot-learning

## Evolutionary loop

The loop: GPT-4 takes task description + current reward + training logs → writes new Python code for reward function. They use [[PPO]] as the RL backbone (fine, it's robust). Code gets executed, gripper learns, metrics come back, LLM sees what worked and what didn't, iterates.

What makes it work: the model can actually reason about *why* a reward failed. If the gripper grasps but drops, GPT suggests penalties on velocity or finger spread. If it overshoots, reward shaping changes. It's not random search; there's actual signal.

The connection to [[Code as Policies]] is interesting but different. Here the LLM writes reward code, not control code. That matters because rewards are differentiable and stable, whereas learned policies are fragile on contact.

They tested on tasks without much contact-rich behaviour. Our soft gripper has compliance, force feedback, partial observability. Not sure [[Domain randomization]] helps here either; soft bodies deform and the sim gap is... soft. It's not just texture randomization.

## Try for the gripper

Want to experiment on our grasp task.

- [x] Read the code (GitHub release is clean, good)
- [ ] Set up Eureka loop on one simple grasp (cylinder, known good handover)
- [ ] Log compute cost per iteration honestly
- [ ] See if GPT finds better reward than our hand-crafted one
- [ ] Decide if this scales to contact-rich stuff or if we're fooling ourselves

The paper is solid, worth re-reading when we prototype. #paper/to-reread
