---
id: p9za8ztn66
tags:
  - work/admin
---

## Summary of progress

Started year intending to publish the world-model work and move to real-robot experiments. We've done that, mostly. The learned models are holding up better than expected on unseen tasks - the generalisation metrics are much better than last year's baseline. Real robot runs are happening now, delayed by about two months, but the data quality is good so far.

The soft gripper prototype is essentially done. We built three iterations, v3 is performing reliably in the test conditions we set. Costs came in under budget which is rare. [[Gripper v3 test results]] will be the technical reference when I write it up properly.

We've submitted three papers this year: two on the world model (one at ICRA, one in review elsewhere), one methods paper on the gripper design. All three have decent chances. Priya has been pushing the robot perception work hard and that's looking solid too.

Staffing has been slower than planned. We lost three months on the real-robot work because Wei only arrived in November instead of August, and the permanent position Dr Okafor wanted to fill still isn't advertised. [[Grant milestones]] shows what we actually hit versus what we said we would. The delays are documented and the funder's already aware, but I need to frame it clearly in the report.

Teaching load has been... a lot this year. I picked up extra hours helping with the undergrad labs, which was good but also meant less deep work on the experiments. [[Dr Okafor meeting|dr Okafor meeting]] mentioned he's suggested I teach fewer hours next term, which is a relief.

## Outputs

- **Papers submitted / accepted**: 3 total (ICRA accepted, one under review, methods paper in prep)
- **Dataset**: Preliminary real-robot manipulation dataset, ___ GB, cleaned and annotated by [NUMBERS TO FILL]. Will release on Zenodo by end of Q1 2026.
- **Prototype**: Soft gripper v3, fabricated with [__] silicone sensors, tested over [___] cycles. Design files to be archived.
- **Code**: World-model training framework updated, [___] commits, will be made public with paper release.
- **Presentations**: ICRA trip approved, Tom and I going. I'll also present at the robotics reading group in February.

## Deviations from plan

Real-robot benchmark delayed by two months. Root cause: Wei's visa took longer than expected, and setting up the test rig on the actual arm revealed cable routing issues we hadn't anticipated. The delay pushed data collection into November-December, which actually improved the seasonal variety in our dataset (different lighting, humidity). Silver lining.

Soft gripper budget: we spent £1,800 on moulds and silicone and have £700 left in the allocation. [[Gripper build budget]] tracks this. Need to buy the final set of actuator components before the financial year ends (March) or lose the budget line.

Hiring: the postdoc position remains open. Dr Okafor's been tied up with other commitments. This meant Priya carried more of the perception work than planned, which she did brilliantly, but it's not sustainable.

#work/admin

## Next year

- Complete the real-robot benchmark dataset and release it
- Write up the gripper work properly (target journal TBD)
- Push the world-model papers through to publication
- Onboard new team member(s) if hiring actually happens
- Reduce teaching hours and focus more on the learning-to-manipulate experiments

小雨 warned me I'm taking on too much again. She's right. I need to actually delegate and stop saying yes to everything.

- [ ] Check with Marta about the consumables underspend (12% according to last reconciliation)
- [ ] Confirm the travel budget for ICRA with finance
- [x] Get gripper v3 test results properly documented

## To check with Dr Okafor

- Deadline for the full report is the 14th - confirmed in [[Dr Okafor meeting|dr Okafor meeting]]
- Ask about the advertised postdoc position timeline
- Discuss the real-robot milestone delay and whether funders need any additional narrative
- Check if there are specific figures he wants emphasised in the outputs section
- The interim funding report we did in August - [[2026-08-20 Funding report draft]] and [[2026-08-18 Funding report numbers]] have the reconciled numbers. Need to confirm if anything's changed since then. There was that 8 percent underspend on the equipment line that Marta flagged - should I mention it or bury it?
- Also: is it too late to adjust the consumables budget line given we're under, or does that get locked in?
