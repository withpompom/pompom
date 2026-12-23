---
id: 3nfkcjnjx3
authors: "Janner, Li, Levine"
year: 2021
venue: NeurIPS
read: 2023-12-14
---

## Idea

Trajectory Transformer frames offline RL as pure sequence modelling. Instead of thinking about policies or value functions, you just predict the next token in a trajectory sequence - state, action, state, action... They use beam search at inference to find high-reward trajectories. The model sees past context and generates futures. Clean formulation #paper #research/robot-learning.

Results are actually solid. On D4RL benchmarks it's competitive with or better than most baselines. The beam search gives you a way to steer toward high returns without explicit return conditioning like [[Decision Transformer]].

## Versus Decision Transformer

[[Decision Transformer]] conditions on return-to-go (desired cumulative reward), which is conceptually nice - you're conditioning on what you want. Trajectory Transformer just does beam search over the model's natural probability distribution, finding trajectories the model assigns high likelihood to.

The return conditioning in Decision Transformer is cleaner in some ways. But Trajectory Transformer's approach doesn't require designing that signal. And beam search is straightforward, even if inelegant.

Both treat RL as sequence modelling, which is the real shift in thinking here. Similar to how [[Gato]] tried to unify everything under transformers, though Gato was... not convincing.

## Meh points

Discretising every dimension feels wrong. They quantize states and actions into discrete bins before tokenizing. Works, but it's a lossy compression step that feels arbitrary. How sensitive are results to bin width? Not thoroughly explored.

Beam search at test time adds computation cost. Not prohibitive, but it's another hyperparameter to tune (beam width). And there's something unsatisfying about needing search at all - why not just sample?

Also offline RL is the easy setting. No distribution shift during training. Would be more interesting to see this on actual online robot learning, but that's not what they tested.

Worth reading though. The core idea is sound and results back it up.
