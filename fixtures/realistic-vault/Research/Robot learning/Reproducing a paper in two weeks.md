# Reproducing a paper in two weeks

## Plan

Started Monday with one goal: reproduce the results from the diffusion policy paper on in-hand object reorientation. They claimed 76% success on their benchmark after training on 2000 demos. We had access to their dataset and claimed-hyperparameters in the appendix. Thought: two weeks, straightforward implementation, should be doable.

The plan was:
- [x] Set up codebase, load data
- [x] Implement the diffusion backbone (UNet encoder-decoder)
- [x] Get loss curves matching theirs within week 1
- [ ] Achieve 76% success
- [ ] Ablate noise schedules

Didn't happen that way.

#research #research/robot-learning

## Week 1

Started implementing the denoising loop. Spent day 1-2 just getting the architecture right - they used a fairly standard UNet with cross-attention for observation conditioning, nothing exotic. The [[Diffusion policy basics]] intuition was clear: denoise action trajectories conditioned on the current state, trade off between 100-step DDPM sampling and 16-step DDIM for speed.

Got the loss moving by Wednesday. Running on 4 RTX 4090s, training loss descended smoothly. That felt good. Then ran inference on validation set: 12% success. Theirs was 76%. Thought maybe the model just needed to train longer.

Spent Thursday and Friday tuning: changed learning rate, batch size, number of diffusion steps. Nothing moved the needle. 12% → 11% → 13%. Random noise. Looked at rollout videos - the gripper was making completely nonsensical movements, like it had never seen an object before. The actions weren't even in a reasonable range.

By Friday I was frustrated. The loss was going down. The architecture looked right. Something systematic was broken but invisible in the numbers.

## Week 2

Monday morning, coffee, looked at the code again. Found it: action normalisation.

I was computing mean and std of the actions across the *entire* dataset to normalise before feeding to the diffusion model. They mentioned in the text "we normalise actions to zero mean, unit variance" but didn't specify which split. I assumed it meant the training set - standard practice. Except I had computed it on the training+validation+test set together. That meant the test set statistics were leaking into the normalisation.

More importantly: I computed the stats wrong. Was taking the mean and std per action dimension separately, which is correct, but I was including trajectories where the gripper was idle (zero action for 50 frames). This compressed the normalisation range for the actual manipulation actions. So when the model tried to output a small action, it got clipped or rescaled.

Fixed the bug. Recomputed stats on training set only, excluded idle frames. Re-ran inference: 71%. Not 76%, but finally in the ballpark. Spent the rest of week 2 trying different schedules and seed values, got to 74% on seed 3, 68% on seed 1, 77% on seed 2.

This is where [[Seeds]] became important. The paper reported one number with error bars but didn't specify how many seeds. Ran 5 seeds total, got {71%, 68%, 74%, 77%, 72%}. Mean is 72.4%, not great. Conclusion: either I'm still missing something, or their claimed 76% included some hyperparameter tuning I didn't know about.

| Seed | Success rate | Notes |
|------|--------------|-------|
| 1    | 68%          | low variance in schedule |
| 2    | 77%          | lucky |
| 3    | 74%          | baseline |
| 4    | 71%          | |
| 5    | 72%          | |

## What was missing from the paper

The normalisation issue points to the real problem: papers omit implementation details that seem "obvious" to the authors but aren't. Here's what actually mattered:

1. **Normalisation split**: they did mention normalisation, but which dataset split? Training only. They didn't say.
2. **Trajectory filtering**: how do you handle demonstrations where the robot is idle? Do you include them? Weight them? They didn't say. (Answer: exclude from stats)
3. **DDIM vs DDPM**: they mention using "diffusion sampling" but the actual wall-clock time only makes sense if you use DDIM with ~16 steps, not 100. I had to reverse-engineer this from their reported inference time.
4. **Action clipping**: what do you do if the model outputs actions outside [-1, 1]? Clamp? Let it through? This affected stability on failed rollouts.
5. **Seed reporting**: they showed error bars but only later (in a follow-up paper) mentioned they ran 10 seeds. I used 5.

The loss curves matching is worthless if the data preprocessing is wrong. 看起来 everything is working but nothing works.

## Rules for next time

1. Before touching code: read every sentence of the methods section looking for **which dataset split** is used for any computation - normalisation, statistics, filtering, train/test split definitions.
2. Before claiming reproduction: run at least 5 independent seeds. Plot the spread. If any seed flips from 70% to 50%, you have a bug, not bad luck. [[Seeds]] - this cost me.
3. Inspect a few inference rollouts by eye before trusting numbers. The 12% success rate should have screamed "something is fundamentally wrong" rather than "just tune more".
4. Email the authors early. I waited until day 10 to ask about normalisation. They replied within an hour with clarification.
5. Log exact git commit hash and hyperparameters with every run. I lost track of what I changed when.
6. Build [[Normalisation bug]] - keep a snippet of the correct implementation and the mistake side by side so future me doesn't repeat it.

Two weeks for reproduction is optimistic unless you have author code or detailed code release. Plan for three with one week as buffer for unknown unknowns. The actual ML work was three days. The debugging was eleven.
