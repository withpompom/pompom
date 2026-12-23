---
id: a8qswem02n
---

## Night before

Print [[Eval protocol]]. Check lighting setup - same angles as last week, no shadows on the workspace. Verify camera calibration done. Charge grippers and all batteries (at least 3 spares for the soft gripper, might fail).

Run through object placement one more time. We're using the 5x4 grid from [[Priya on eval protocol#What I will change]], which is tedious but actually works. Pre-position all objects in labeled containers so setup takes under 2 minutes between trials. Tom's labeling system is messy - redo it.

- [x] Charge batteries
- [ ] Print checklist and protocol
- [ ] Verify camera calibration
- [ ] Pre-label object containers

Email Priya and Wei: confirm they're both coming. Need at least two people for logging - one watches the trial, one records. If something fails (gripper slip, object flies off table, whatever) we log it immediately using the taxonomy from the protocol.

Check that the policy order file is actually randomized. Priya was right about blinding - I was going to run them in order, which is sloppy. Can't argue with that.

## On the day

Arrive early. Run three warm-up trials before we start logging anything - grippers behave differently when cold.

- [ ] Warm-up trials (3x, not logged)
- [ ] Reset workspace completely

Set up cameras. Level the table. Light check - consistency matters more than perfection.

Priya logs trials. Wei resets. I manage the policy queue and watch for edge cases. Each trial: reset → place objects → run policy → log result. Twenty trials per task as planned.

Failure logging is critical. We have the taxonomy from [[Eval protocol]]: gripper failure, placement error, trajectory collision, timeout, success. No vague notes. If something looks weird, photo it before reset.

- [ ] 20 trials logged with failure codes
- [ ] All photos backed up

## After

Review failure logs same day while fresh. If more than 2 identical failures, don't write it off - means something systematic. Run diagnostics on gripper tomorrow if needed.

Backup data to the lab server. Spreadsheet with trial timestamps, policy, object configuration, result, notes. Then I'll run the Wilson interval analysis Priya mentioned - proper confidence intervals, not just means.

#research/robot-learning
