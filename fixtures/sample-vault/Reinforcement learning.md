---
id: rl6gh2
aliases: [RL]
tags: [research]
---

# Reinforcement learning

Learning by trial and error from a reward signal. Model-free methods learn a policy or value function directly; model-based methods first learn a [[World models|world model]] and plan inside it.

## Words that come up

| Term | Meaning |
| --- | --- |
| Policy | What the agent does in each state |
| Value | How good a state is, counting future reward |
| Rollout | One run of the policy from start to end |
| Horizon | How many steps ahead the agent looks |

The horizon trade-off is the same one [[模型预测控制]] makes: look far and compound errors, look near and miss the goal.
