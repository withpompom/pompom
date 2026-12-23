---
id: qc0nf46dpk
tags:
  - work/meeting
date: 2026-09-14
attendees: [Dr Okafor, Priya, Tom, Wei, Marta, Qiao]
---

Okafor opened with world models. Numbers are... fine. Not great. KITTI benchmark at 62.3% L2 error, up from 58 last month, which is decent progress but we're still lagging behind the baseline from that Berkeley paper. Priya and I went through the latest eval config during [[2026-08-14 Project sync Priya]] - we've split the remaining experiments to hit the deadline in November. The stochastic sampling is helping with the multimodal predictions, at least. Wei's been running ablations on the encoder depth, which should give us more insight by next week. Tom's not happy with the temporal consistency loss, wants to reweight it. Told him to write it up and we'll discuss proper benchmarking before changing anything.

## World models

The evaluation pipeline is finally stable. [[2026-08-14 Project sync Priya]] sorted most of the config nightmares - Priya's taking the multi-object occlusion tests, I'm covering the long-horizon predictions on the tabletop domain. We need to run at least 500 rollout episodes each to get statistical significance. Timeline's tight but doable.

One thing that's still bothering me: the model predicts object trajectories reasonably well but struggles with contact dynamics. That's the whole point of the soft gripper, isn't it - we need to predict deformation under contact, not just movement. Need to think about whether we can inject more tactile sim data or if it's a fundamental model capacity issue.

| Benchmark | L2 Error | Δ from last month | Status |
|-----------|----------|------------------|--------|
| KITTI | 62.3% | +4.3 | On track |
| RoboNet tabletop | 71.8% | -2.1 | Improving |
| Contact (synthetic) | 78.2% | -0.8 | Too high |

> [!warning]
> Contact prediction is still weak. Check if we need domain-specific losses or more synthetic data generation before the demo.

## Gripper

Tested the updated texture on the fingertips. [[2026-07-15 Gripper 测试结果]] showed we were failing on smooth objects - the bottle slip was killing us. Sam's been helping me sand down the silicone, added a crosshatch pattern. Tried it last week, unofficial numbers are better. Got 16/20 on the eggs (soft), 15/20 on the bottle now. Not perfect but acceptable for a demo, which is the point.

Marta's been on top of the pump assembly. No leaks in pressure testing, response time is 40ms, which meets spec. The control board is talking to the main system without errors. We're ready for integration.

- [x] Texture refinement with crosshatch pattern
- [x] Pressure seal validation
- [x] Control board integration
- [ ] End-to-end gripper-robot test on actual arm (this week)

[[2026-09-28 Demo day 安排]] is in two weeks. The gripper's the main attraction but it needs to be rock solid. We're planning to do an egg pick and a soft toy grab. No room for failure modes.

## Robot time

This got heated. The lab has one UR10e and Tom wants it for thesis data collection starting next week. Wei needs it for gripper integration testing. Okafor's running out of calendar space and honestly so am I. We can't have both of them on the robot at the same time and this has been a problem since July.

Ended up allocating:
- Monday/Wednesday 2pm-6pm: Wei for gripper integration
- Tuesday/Thursday 9am-1pm: Tom for thesis data (manipulation sequences)
- Fridays: flexible, whoever has the higher priority that week

Tom wasn't happy - says Thursday to Tuesday is fractured. But there's no other solution right now unless we get funding for a second arm, which isn't happening this year. Wei's demo-critical anyway. Tom's timeline is longer. He'll have to work with it.

> [!tip]
> Document the schedule in the lab wiki. Get Marta to send a calendar invite to everyone.

## Thesis timelines

Tom's doing object insertion tasks. Says he needs 800+ demonstrations but only has 200 good ones. At his current collection rate, that's another 6-8 weeks of robot time just for data. Worried about his January deadline. Priya's postdoc ends in April but her paper's nearly done - should be on arXiv by October.

My own stuff: the world model paper's first draft due to Okafor by mid-October. Demo has to work by end of September. Then clean up for submission. Realistically November journal submission if we don't find major issues in testing.

## Actions

- [ ] Run contact prediction error analysis - is it model capacity or data? (by Friday)
- [ ] End-to-end gripper-robot test, document any issues (by Wednesday)
- [ ] Talk to Tom about his data collection strategy - maybe we can batch some demos
- [ ] Schedule [[2026-09-28 Demo day 安排]] planning meeting with the full team (this week)
- [ ] Follow up with Priya on the November deadline - check if there are any blockers
- [ ] Update [[2026-09-14]] with today's notes and robot schedule

Okafor seems reasonably happy overall. The gripper demo is the big bet right now. Everything else is on track if we don't lose robot time to breakdowns.
