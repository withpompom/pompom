---
id: x3z5dg8mka
tags:
  - work/teaching
---

## Weekly outline

10 weeks, split roughly: 3 on kinematics, 2 on control, 2 on learned models, with buffer weeks for coursework feedback and catch-up. 

| Week | Topic | Assessment |
|------|-------|------------|
| 1–3 | Kinematics (forward, inverse, Jacobian) | |
| 4–5 | Control (trajectory tracking, impedance) | Coursework 1 due end of week 5 |
| 6–8 | Learned world models | [[Coursework 2 spec]] due end of week 8 |
| 9–10 | Applications + revision | |

The week 4 lecture kinematics needs to be clearer than last year's version - that example of the 3-link arm singularities confused half the room. I'll add more intuition and maybe split it into two shorter sessions rather than one dense 2-hour block.

Control section should flow into learned models without feeling abrupt. Want to show how a simple learned dynamics model outperforms hand-tuned controllers in simulation.

## Coursework

Two pieces: kinematics/control hands-on in week 5, then [[Coursework 2 spec]] in week 8 (implementing a small learned model). Stagger them so students aren't drowning. First one is mostly hands-on with simpler write-up; second is more about the learning component and brief technical report.

Need to decide on starter code for both. Probably provide a working simulation scaffold for CW2 so they can focus on the learning bit, not debugging physics engines.

## Things to cut

Week 7 is genuinely too packed right now. Currently have two lectures plus lab sessions plus people are still working on coursework 1. Either move one control lecture earlier (into week 5 or 6) or condense week 7 to one lecture + structured review session instead.

Also: have we confirmed [[TA hiring]] yet? Need two TAs for the lab sessions. That affects how much ground we can cover in weeks 6-8. If we only get one, I'll have to make the coursework more self-guided.

Consider dropping the optional session on trajectory optimization - nice to have, but not essential if time is tight.

See also: [[Week 4 lecture kinematics|week 4 lecture kinematics]]
