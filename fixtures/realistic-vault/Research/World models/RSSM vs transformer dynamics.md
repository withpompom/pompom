---
id: 6e20zx931f
status: active
project: World model paper
---

# RSSM vs transformer dynamics

## Setup

Running the pick-and-place benchmark on two dynamics models now. RSSM is the baseline - recurrent state-space model, nothing fancy, learns a latent state and predicts the next one given action. Transformer dynamics is what it sounds like: stack of transformer blocks instead of RNN cells, attending over the sequence of past states and actions to predict forward. Both trained on 50k trajectories from the robot, predicting 16 steps ahead on test rollouts.

The motivation: RSSM has worked fine for single-arm manipulation, but transformer architectures are getting better at everything else. Worth checking if they help with the world model. Also Wei asked about it during his visit and Priya thinks the attention mechanism might help with occlusion reasoning, which matters when the gripper blocks the camera view.

Latent dimension 256 for both. Same data augmentation (random crops, colour jitter). Training for 200k steps with early stopping on validation loss. [[Stochastic vs deterministic latents]] - using deterministic latents here since we're planning with MPC, not VAE stuff. Single seed initial results in early December, then scaled to 5 seeds in January.

## Results so far

[[Results table v3]] has the full picture. Transformer gets 78% success on the test set at 16-step prediction horizon, RSSM is 71%. That's 7 percentage points, which feels meaningful - the difference between "mostly works" and "actually reliable". Baseline TD-MPC2 is 74%, so the transformer beats both.

But there's a catch. Look at the individual seed results - seed 3 for the transformer is a complete outlier at 68%. Seeds 0, 1, 2, 4 are all 79-80%, then suddenly seed 3 drops. RSSM is more consistent: 70-72% across all seeds, no weird variance. Priya noticed this first, said it looks like a bad random init for seed 3. I've rerun it twice and it's reproducible, so something about that particular weight initialization leads the transformer into a local minimum.

Reconstruction error on held-out test trajectories:

| Model | 4-step MSE | 8-step MSE | 16-step MSE | Std (5 seeds) |
|-------|-----------|-----------|-----------|---------------|
| RSSM | 0.042 | 0.089 | 0.187 | ±0.012 |
| Transformer | 0.038 | 0.076 | 0.154 | ±0.018 |
| TD-MPC2 baseline | 0.041 | 0.082 | 0.165 | ±0.009 |

Transformer is better on reconstruction at every horizon. But that doesn't directly translate to control performance - it's not the same thing as planning success.

## Where the transformer breaks

> [!warning]
> Transformer attention gets expensive and unstable at longer horizons. The 16-step window is fine, but we tested 24-step prediction and it falls apart. Attention weights become increasingly diffuse - the model stops being able to figure out which past states matter. RSSM just... keeps predicting, degrades gracefully.

Also, the initialization problem. I've tried different learning rates, warmup schedules, Layer Norm placement. Seed 3 still underperforms. It's not a data thing (all seeds see the same training data) and not a code bug (runs the same each time). Just bad luck with random init + transformer's loss landscape being more jagged.

Interpretability is worse too. With RSSM you can look at the hidden state dynamics, see what's happening. Transformer attention is a black box - 8 heads, 256 dimensions, good luck understanding what it learned about occlusion or gripper dynamics. Priya wanted to visualize attention patterns on the gripper videos and gave up after an hour.

Tom asked about extrapolation. Both models fail at 32+ steps (everything does on this task). Neither generalizes well to new object shapes outside the training distribution. Not a differentiator.

## Cost

[[Compute budget]] is tight. Each transformer run takes 18 hours on A100. RSSM is about 6 hours - 3x cheaper. Over 5 seeds that's 90 hours vs 30 hours. We've used most of the monthly quota already between the two models and the ablations. Marta said she can squeeze in maybe 5 more runs before month end, then we're queued behind the vision team.

If we commit to the transformer for paper 2, we need to run more ablations: attention heads, layer depths, warmup schedules to fix the seed 3 problem. Another 20-30 runs minimum. If we stay with RSSM, we can do that work in a week and move on to actual planning experiments.

## Decision (not yet)

The transformer is better. 7 points on success rate is real. But the cost and variance are bothering me. RSSM is boring but it works, and I'm not convinced the transformer advantage will survive transfer to a real robot - sim-to-real usually cares more about stability than peak performance.

Need to talk to Dr Okafor about the time/performance tradeoff. Also want to run one more experiment: take the best RSSM run and the best 4 transformer runs (excluding seed 3), train an ensemble planner on top and see if that closes the gap. If ensemble RSSM matches single transformer, then we save compute and the story is cleaner.

Also calling Mum Sunday - she always has opinions on decisions even when she doesn't understand the research. Usually helpful somehow.

#research/world-models/latent
