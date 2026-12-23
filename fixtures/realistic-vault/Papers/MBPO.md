---
id: fpan6mp1mx
authors: Janner et al.
year: 2019
venue: NeurIPS
read: 2024-12-12
---

## Idea

MBPO (Model-Based Policy Optimization) is a practical approach to offline RL that branches short model rollouts from real data. The key insight: rather than trusting a learned world model for long imagined trajectories (like [[Dreamer v1]] or [[DreamerV3]] attempt), use it only for brief rollouts starting from observed states, then switch back to real data. This keeps you close to the data distribution where the model is most reliable.

The method interleaves: collect real transitions, learn a dynamics model (ensemble-based, so [[PETS]] thinking on epistemic uncertainty applies), generate synthetic data via short imagined rollouts, train policy on mixed real + synthetic batch, repeat.

## The bound

They derive a monotonic improvement guarantee. If the model error is bounded, then:

$$J(\pi) \geq J(\pi_0) - \epsilon$$

where the bound depends on rollout horizon $H$, model error, and how far you've drifted from real states. Longer rollouts accumulate error faster. The practical payoff: you can quantify how much you're risking by trusting your learned dynamics.

## Rollout length

This is the crux. Short rollouts (3-5 steps) work well because the error hasn't compounded much. The ensemble disagreement acts as a warning signal. Beyond ~5-10 steps, model error dominates and you start hallucinating trajectories that look good in the imagined world but diverge from reality. We should test this on our gripper data.

## Thoughts for us

MBPO feels more honest than pure imagination-based methods. It doesn't pretend we can dream far into the future; it just borrows a few steps to augment data efficiency. Tom and Priya should look at this for the soft gripper work - we have decent real rollouts, so mixing in short imagined ones could help when data is scarce.

The ensemble model + short horizons is appealing. Less compute than [[DreamerV3]], clearer guarantees. Obvious question: can we use disagreement to adaptively choose rollout length per state? #paper #research/world-models
