---
date: 2026-08-10
attendees: [Dr Okafor, Priya, Tom, Marta, Qiao]
---

## Cluster quota

IT have new allocation rules starting September. Everyone gets a base 500 GPU hours per month, then can request additional time if we justify it. Dr Okafor wants us to be more careful about what we actually need - Tom's been running things inefficiently, jobs sitting in queue for days. Need to audit our current usage and write up a proper plan for what we actually require for the world model training runs. Tom should do this, he's been hogging most of it anyway.

- [ ] Check our September quota application before next week
- [x] Tell Tom to document his job specifications

## Submission plan

Priya's paper on the soft gripper is ready to submit to ICRA. She's aiming for end of August, which is tight but doable if she finishes revisions this week. We discussed the experiments - the force feedback results are solid. Dr Okafor wants her to run one more comparison with the baseline gripper design before we lock it down. Wei can help with that since he's already familiar with the test rig.

Related to [[2026-07-09 世界模型讨论]] - we need to make sure Priya's gripper control work doesn't conflict with our world model paper timeline. Might be good to have both out by early 2027.

> [!note]
> Priya mentioned she wants to include the sensitivity analysis in supplementary material rather than main text. Saves space and keeps the narrative tighter.

- [x] Reviewed Priya's draft
- [ ] Priya: run baseline comparison
- [ ] Dr Okafor: final sign-off on submitted version

## Dataset release

This got heated. Priya wants to release the manipulation dataset alongside the paper submission for reproducibility. Dr Okafor is worried about scooping - if we release before the paper's published, other labs could use it immediately. I see both sides. Priya's right that sharing helps the field, but also we've put months into collecting this data.

Compromise: release it on the camera-ready deadline, not before. That gives us a buffer and shows good faith to reviewers. Dr Okafor agreed but not happily.

#work/meeting
