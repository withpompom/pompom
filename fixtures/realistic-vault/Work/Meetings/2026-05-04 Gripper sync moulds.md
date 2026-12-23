---
id: k35h0exj9w
tags:
  - work/meeting
  - work/gripper
date: 2026-05-04
attendees: [Qiao, Tom, Wei]
---

# 2026-05-04 Gripper sync moulds

## What failed

First 3D print of the mould warped badly - the fingers came out asymmetric, one side nearly 2mm off spec. Tom printed it in standard resin but didn't account for the support material stresses. Basically useless. We're ditching the printed mould approach.

Discussed with Priya: next iteration we go resin cast instead. More work upfront but better tolerances and we can iterate faster once it's set. Should have done this from [[2026-03-20 Gripper sync]] but we were trying to save time.

## Material tests

Need to finalise Shore hardness before we commit to the cast mould. Running two parallel tests:

| Compound | Shore hardness | Use case |
|----------|---|---|
| 00-30 | Softer, more compliant | Gentle grasping, textile |
| 00-50 | Firmer, better shape retention | Rigid objects, load-bearing |

Cure time is solid at 6 hours for both at 60°C. Priya will do tensile testing next week.

> [!note]
> Wei mentioned the 00-30 might creep over time under sustained pressure. Need to check literature on this before we pick one.

- [x] Get resin from supplier (already ordered)
- [x] Design cast mould geometry 
- [ ] Run Shore hardness A samples
- [ ] Document results in [[Gripper design log]]
- [ ] Decision call with Dr Okafor by end of week

## Plan

Cast mould ready by next Friday. Once we have the Shore hardness data, we'll pick one and do a full batch - enough fingers for three complete grippers plus spares. Marta is liaising with facilities about the oven space.

If this works, we're back on schedule. If not, we're looking at losing another two weeks.
