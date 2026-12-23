---
id: w9d4gyd674
tags:
  - paper
  - research/world-models
authors: Silver et al.
year: 2017
venue: arXiv
read: 2025-04-03
---

# AlphaZero

## Summary

Single RL agent trained on Go, chess and shogi - same algorithm, no human data, no domain knowledge beyond basic rules. Trained itself to superhuman level in each game through pure self-play. The 2016 version (AlphaGo) needed human game records and supervised learning; this was the breakthrough that removed that entirely. Read it because the generality was striking - one neural net architecture handling three completely different games. #paper

## Self-play loop

Monte Carlo tree search guided by a neural network (policy + value head). Play against itself, store trajectories, retrain the network on those games. The tree search improves move selection each iteration, so the self-play becomes progressively stronger. The network learns from its own play, not grandmaster records. Loop runs until convergence. Reminds me why [[AlphaGo Zero 读后]] fascinated me so much - watching a system rediscover opening theory that took humans centuries. Though here it's three games at once.

Speed matters: AlphaZero needs serious compute. TPUs, thousands of games in parallel. Not something you run on a laptop, which is why most of my own experiments stay much smaller.

## Versus MuZero

[[MuZero]] takes this further - doesn't even need to know the rules. Learns a latent model of the environment from scratch. AlphaZero still assumes you hand it the game rules (legal moves, terminal states). MuZero learns what matters for planning without explicit rules, which feels more like real learning. But AlphaZero's constraint is not a weakness, just different. You give it the scaffolding, it learns strategy.

The comparison matters for my gripper work. Do I want to specify the physics, or let the model learn dynamics? AlphaZero's approach (rules given, strategy learned) versus MuZero's (everything learned). Depends what you trust.

Original AlphaGo with MCTS is still what got me thinking about this path - see [[围棋 AlphaGo 原版]]. But AlphaZero showed the template could scale past 围棋.
