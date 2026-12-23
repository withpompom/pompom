---
id: gmzyyyscj4
tags:
  - work/meeting
  - work/gripper
date: 2026-03-18
attendees: [Qiao Lin, Marta, Wei]
---

## Materials 对比

Tested the two silicone samples from last month. Shore 00-30 is basically jelly - 太软了，gripper fingers won't maintain any grip shape, just collapse. We could manipulate it however we want but that's not the point. 拿起东西的时候完全hold不住。

Shore A 10 is better for actual gripping - 手指能maintain stiffness，picks up objects properly. Problem is the tears. 特别是在 finger joint 这个地方，材料容易开裂，especially under repeated bending. Priya noticed it after like 50 cycles, not ideal.

| Shore Grade | Grip Strength | Rigidity | Durability |
|---|---|---|---|
| 00-30 | Poor | Too floppy | N/A |
| A 10 | Good | Decent | Tears at joints |

## Decision

Need to test intermediate hardness. Shore 00-50 might be the sweet spot - 硬度更高但still soft enough for compliant contact。Marta will order both the 00-50 and another batch of A 10 (different formulation maybe) to see if we can fix the tearing issue. Could be material defect or mould design problem.

Before we commit to moulds again we need at least 100-200 cycles of testing on both samples. 不想repeat 上次的situation with the resin warping。[[2026-05-04 Gripper sync moulds]] was already frustrating enough.

Also need to think about whether the finger geometry itself is contributing to stress concentration at the joints. Tom mentioned this in the last sync but we haven't tested it properly yet.

## To do

- [x] Compare Shore 00-30 and A 10 experimentally
- [ ] Marta to order Shore 00-50 samples + new batch A 10
- [ ] Run 200 cycle durability test once samples arrive
- [ ] Document tear locations and failure mode in detail
- [ ] Ask Tom about finger geometry stress analysis

Check in with the team at [[2026-03-20 Gripper sync]]，但那个note是关于 pneumatic pressure的。This is more recent。
