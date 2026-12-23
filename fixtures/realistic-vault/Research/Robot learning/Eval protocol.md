---
id: 6y1h98hhz0
tags:
  - research
  - research/robot-learning
---

## Goals

We need a proper protocol for evaluating learned policies on the real arm. The world model work (Eval protocol draft) is solid, but moving to physical tasks requires different thinking. Not just about whether the task succeeds - need to understand *why* it fails, how long things take, and whether we're actually learning anything transferable or just overfitting to our specific setup.

The gripper is stable now after the cable-snag issues from last month ([[Real robot failure log]]), so we can run more systematic tests. Want to evaluate:
- Grasp success on unseen objects
- Manipulation robustness (can it place the object where we ask?)
- Generalization across poses and surface friction
- Whether the learned representations actually help, or if we're just memorizing trajectories

Also need something [[Priya on eval protocol|priya on eval protocol]] and Tom can defend in papers. Blinded trial order, proper failure taxonomy, not just "it worked or it didn't".

## Trial design

5x4 grid of object placements. That's 20 positions per task, which gives us good coverage without being ridiculous. Objects placed roughly on a standard placement surface (the white mat, same one). Each object appears 4 times in different positions across the run, so 20 trials per task minimum.

Policy order is randomized and blinded - I'll code this up so Tom and Priya don't know which policy is which until results are logged. Prevents unconscious differences in how we reset, how we interpret ambiguous outcomes, etc. Learned the hard way that "blind" actually matters.

| Metric | Target | Notes |
|--------|--------|-------|
| Trials per task | 20 | 5x4 grid |
| Policies per run | 3-4 | Random order |
| Seeds per policy | 2 | Variability check |
| Manual resets allowed | Yes | Only for clear failure |

- [x] Code up randomization
- [x] Label grid positions
- [ ] Calibrate lighting (depth is noisy in shadows)
- [ ] Test gripper repeatability on familiar object
- [ ] Run 10-trial pilot with one policy

Between each trial: full reset to home position, gripper opens fully, check for object damage or gripper state drift. If the arm or gripper looks weird, we stop and diagnose before continuing. Tom will write this down because I'll forget.

## Failure taxonomy

[[Success rate is not enough]] - we need to know what broke and why. Built this from [[Real robot failure log]] patterns and thinking about what the model actually learns from.

- **Success**: Object grasped and placed in target region within bounds, arm homed cleanly
- **Missed grasp**: Gripper closed on nothing or slipped immediately. Usually depth noise near edges
- **Wrong placement**: Grasped the object but placed it outside target, or orientation wrong
- **Grasp-to-place failure**: Lost object mid-way or during manipulation
- **Gripper jam**: Mechanical failure, cable snag, or wedged finger (rare now)
- **Timeout**: Policy didn't converge after 60s
- **Sensor dropout**: Camera loss or arm feedback failure (log separately, don't count as policy failure)

Each failure gets logged with: which trial, which position on grid, object identity, frame where it failed (if video), and my best guess at root cause. Priya wants to do clustering on the failure modes post-hoc, which is fine.

## Statistics

Using Wilson score intervals for binomial confidence bounds, not just naive percentage ± binomial variance. Priya was right about this even though it's a bit annoying. Report as: success_rate [lower, upper] at 95%.

For each policy: sample mean success rate across 20 trials, with confidence interval. For [[Success rate is not enough]], also log median time-to-completion per successful trial, count of regrasps (gripper open-close before placement), and failure mode distribution.

If we have 2 seeds per policy, report both separately. We're not averaging across seeds - want to see the variance.

For comparing policies: only call one policy better if confidence intervals don't overlap. Otherwise we don't have enough trials. Can do a Bayesian comparison later if needed.

## Logistics

- Each run takes roughly 2-3 hours (20 trials × ~8 min per trial including reset, plus ~30 min debugging)
- Runs on Monday/Wednesday/Friday afternoons (less thermal drift in the lab)
- I'll be there for all runs this month. Need Tom to log carefully
- Video from top-mounted camera, saved with timestamp
- Backup power for the arm (last thing we need is an uncontrolled drop)
- Objects stored in same box between runs, same order

Start with one task - tower stacking - before expanding to others. Get the protocol tight first. #research

See also: [[Eval protocol draft|eval protocol draft]]
