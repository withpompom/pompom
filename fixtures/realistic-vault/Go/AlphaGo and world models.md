---
id: 6qbwyrmhsy
---

## What AlphaGo actually did

AlphaGo was three things working together: a policy network, a value network, and Monte Carlo tree search (MCTS). The policy $\pi_\theta$ learned to predict what a strong player would do in any position. The value $V(s)$ learned to predict who would win from any position. Then MCTS used both to search ahead, sampling moves from the policy and backing up wins found by the value function. The formula is roughly:

$$Q(s,a) = \frac{1}{N(s,a)} \sum_{i=1}^{N(s,a)} V(s_i)$$

where $N(s,a)$ is the number of times action $a$ was tried from state $s$, and $s_i$ are the resulting states.

The policy kept the search tractable by proposing good moves early. The value network let you stop searching deep and still make good decisions. Between them, AlphaGo could play 19x19 Go, a game with roughly $10^{170}$ positions, using only millions of positions evaluated during search.

It was clever. It was also possible because Go has properties that make learning and planning straightforward.

## Why Go is easy for a model

Go is easy for a learned world model because the world is fully observable, deterministic, and known. When AlphaGo looks at a board, it sees everything. There is no hidden state. Move a stone, see the result immediately. The rules are fixed. A neural network can learn accurate forward models very quickly.

Search is clean too. In Go, you think ahead by mentally placing stones and asking "what happens next?" The outcome of any move is fully determined by the position and the rules. You can chain moves forward with absolute certainty. The board state is also compact and can be rendered into a small image and fed to a CNN. The action space is large (361 moves on 19x19) but discrete and regular.

And Go has a natural evaluation criterion. Either you win or you lose. The value function has a clear target: predict the probability of winning from this position. No ambiguity. No reward shaping needed. Just outcomes.

The search tree grows exponentially, yes. But the policy network prunes it massively by proposing only moves worth considering. In practice, MCTS explores maybe 100,000 positions to play one move well. The value network provides bootstrapping, so you don't need to search to the end of the game.

See [[Move 37]] for what it felt like when AlphaGo proposed something no human would. That move came from a policy network that had learned Go's intuition without being told it was impossible. See also [[MuZero]] on how even the rules don't need to be given.

## What breaks with robots

Robot manipulation is almost none of these things.

The world is _not_ fully observable. Your gripper has proprioceptive feedback but the object's internal state, its friction, how much it has deformed, whether dust is on the surface, these are hidden. Cameras see occlusions. You have to infer the state and maintain uncertainty.

The world is _not_ deterministic. Push an object with the same force twice and friction, air currents, microscopic surface irregularities cause different outcomes. You get a distribution, not a single trajectory. Forward models must be stochastic.

The action space is continuous. A gripper's position and force exist in $\mathbb{R}^n$. There is no natural discretisation. You can't enumerate good moves, and the policy must output a continuous distribution, often conditioned on real-time sensor feedback.

The outcome is ambiguous. Did we grasp the object? How firmly? Will it slip if we lift faster? Success is not binary. It is a spectrum. What does the value function even predict? Probability of success? Grasp quality? Expected future reward? The reward is sparse and delayed.

And contact is messy. When the gripper touches the object, the physics becomes tactile and nonlinear. Our forward models are crude. We can simulate frictionless rigid body dynamics, but once contact happens, learned models have to fill huge gaps in our understanding. The local stochasticity is large.

- [x] finish half marathon training, finally
- [ ] reread contact-rich manipulation papers by Ichnowski et al
- [ ] talk to Priya about where our world model fails most often

That said, there is real work now in learning latent dynamics models for manipulation. [[Go 和 planning]] is where I think about whether Go intuition helps here. The answer is: it helps with patience and with noticing when your mental model has diverged from reality. It does not help with the physics. You cannot play fast intuitive Go on a task whose rules you do not know.

## Reading list

- Silver et al. on AlphaGo's architecture and the value and policy networks
- Schaal, Ijspeert et al. on learning forward models and model-based control (old but foundational; read before AlphaGo)
- [[MuZero]] showed learned models need not have a reward function, only predictions useful for search
- Hafner et al. on world models and planning in learned latent space (Dreamer), closer to what I want to do
- [[围棋和研究]] and [[神之一手]] on what Go teaches about intuition and error
- Contact dynamics: Hogan and Brock's review, and Agrawal et al. on learning contact models from video

Read [[神之一手]] for Lee Sedol's move 78 in game 4. It showed something even AlphaGo could not see. That moved me more than AlphaGo's wins.

#go
