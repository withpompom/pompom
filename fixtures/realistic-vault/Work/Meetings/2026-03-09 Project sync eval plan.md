---
id: yvgfjccyja
date: 2026-03-09
attendees: [Qiao Lin, Priya, Tom]
---

Went through eval plan with Priya and Tom today. Been overthinking this, but we've settled on something concrete now.

## Metrics

Standard stuff: MSE on end-effector position, we'll also track object displacement error since that's what actually matters for the gripper. Priya wants to add a "consistency" metric - rollout the model twice from the same state, measure divergence. Makes sense given how much we've been talking about stochasticity at [[2026-03-11 Reading group Dreamer]].

| Metric | Horizon | Notes |
|--------|---------|-------|
| End-effector MSE | 10 steps | Primary |
| Object displacement | Full episode | Ground truth from simulator |
| Rollout consistency | 10 steps | Priya's idea, stochastic samples |
| Prediction variance | Step-wise | Sanity check |

## Decisions

Fixed on 50 held-out pushing episodes. Tom wanted more but we're already at 200 total, and honestly 50 is reasonable for early validation. We can always expand later if needed.

10-step rollout horizon - this was the contentious one. Priya argued for longer, but the gripper dynamics get weird after step 8 or so (soft material creeping, etc). Tom suggested adaptive, but that's overcomplicating. 10 steps, fixed. Revisit if it's clearly wrong.

Training/val/test split: 120/30/50. Tom's handling the data pipeline.

- [x] Agree on metrics with the team
- [ ] Implement consistency metric (Priya's doing this)
- [ ] Run baseline model through full eval by end of month
- [ ] Write up eval protocol for [[2026-03-16 Lab meeting|lab meeting]]

## Open questions

Do we freeze the gripper model or let it train? Right now it's frozen, which feels conservative but might be the right call for isolating world model performance.

How much does performance actually matter at 10 steps vs longer horizons in real robot transfer? Haven't thought through this carefully yet - need to talk to Dr Okafor.

#work/meeting #work
