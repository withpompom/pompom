---
id: 9gnmgrrs60
tags:
  - research/world-models/eval
  - research
status: draft
project: World model paper
---

# Eval protocol draft

## Why pixel metrics are not enough

We've been stuck on pixel-level metrics (MSE, PSNR, FVD) for years and it shows. A model that predicts pixel values perfectly tells you almost nothing about whether it's useful for control. [[FVD is not enough]] makes this painfully clear: two models with identical FVD scores can differ by 20 percentage points on actual planning success. The pixel distribution looks right but the model fails to capture the dynamics that matter for manipulation.

This is especially true for contact-rich tasks with the soft gripper. A small error in predicting when contact happens, or the forces involved, cascades through a rollout. The model learns to match average pixel statistics while getting the contact events completely wrong. We need to measure what actually matters: can the model help the robot plan useful actions?

The current literature uses FVD because it's fast to compute and lets you publish numbers. But internally we've known for months that our RSSM and transformer models behave very differently in closed-loop planning even when FVD scores are close. [[评测指标]] has our working list: we need long-horizon prediction error, planning success rate, and contact-event accuracy at minimum.

## Splits and seeds

Hold out 200 full episodes for evaluation, never touched during training. This is non-negotiable. We've been sloppy about train/val split before.

Run everything with 5 random seeds. I know this seems excessive for architecture comparison, but [[Results table v3]] shows exactly why it matters: the transformer model gets 78% mean planning success with std of 3.2%, but seed 3 is an absolute outlier at 67%. One seed makes the difference between "clearly better" and "actually uncertain". Report mean and std over seeds every time.

For the gripper project specifically, use different held-out object sets for each seed. If we always test on the same 200 episodes, we're not really testing generalization.

| Seed | RSSM | Transformer | TD-MPC2 |
|------|------|-------------|---------|
| 1    | 72%  | 79%         | 74%     |
| 2    | 70%  | 77%         | 75%     |
| 3    | 69%  | 67%         | 73%     |
| 4    | 71%  | 81%         | 74%     |
| 5    | 73%  | 78%         | 76%     |
| Mean | 71%  | 78%         | 74%     |

## Metrics

**Rollout error over horizons**: Predict 1, 8, and 32 steps ahead. Use MSE on proprioception and image patches (not full frame). Track separately because they tell different stories: MSE grows differently for different model types and we need to understand the pattern.

**Planning success rate**: Run MPC with each world model, fixed horizon, target reach tasks. Count success as gripper within 2cm of target at final step. This is noisy but it's the one metric that actually matters for deployment.

> [!warning]
> Don't use planning success as your only metric. A model can get lucky on easy tasks or fail systematically on certain object types. You need success rate *plus* rollout error *plus* contact accuracy to understand what's happening.

**Contact event accuracy**: This is the one I'm least confident about, so we need to get it right. Binary classification: does contact happen between step t and t+1? Use precision and recall separately because model behavior differs (some models undershooting, some over-predicting contact). Test on 500 contact/no-contact pairs held out from training.

- [x] Implement contact event extraction from ground truth trajectories
- [ ] Define "contact" threshold (force > 0.5N for at least 20ms)
- [x] Get contact labels for held-out set
- [ ] Test contact prediction on RSSM baseline

## Planning-based evaluation

Real robot eval should follow [[Eval protocol]]: the 5x4 object placement grid, 20 trials per task, blinded policy order, and failure taxonomy. [[Priya on eval protocol]] pointed out that my draft had the grid wrong (too small) and that we must use Wilson score intervals instead of simple binomial confidence intervals. She's right, though I'll admit I resented having to redo the whole thing. But her point stands: with small trial counts (20 per condition), Wilson intervals give better coverage.

The key insight from the closed-loop sim planning is this: if a model can't predict rollout error correctly, it won't plan useful actions. Even if it gets 90% planning success on easy reaches, it'll fail on constrained tasks where the margin for error is 1cm. So design the planning experiments to stress-test:
- Reaches to hard-to-see corners
- Multi-contact grasps
- Trajectory tracking (not just reaching)

Randomize trial order within a session. Include at least two models per session so the robot sees different behaviours and we can spot systematic failures (e.g. model always overshoots in one direction).

## Open questions

Why does the transformer overfit so badly on seed 3? Is it a bad random init, or did something go wrong with training? I need to check the loss curves.

Should we report long-horizon planning success (32-step MPC) or short (8-step)? Short horizon favours myopic models that do local prediction well. Long horizon is more realistic but noisier.

Contact accuracy: is binary classification the right framing? Maybe we should predict contact force magnitude and then threshold. Or just learn a contact classifier separately and freeze it. 肌肉酸软... I'm overthinking this. Start simple.

Do we need to test on new object categories, or is generalizing within the training distribution enough for now? Priya says new categories, Tom says we should get the basics right first. Probably both matter but in different phases.
