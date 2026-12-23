---
tags:
  - project/gripper
  - hardware
version: v3
status: draft
---

Been going back and forth on this for a couple weeks now. Need to make a call for [[v3 plan]].

## Bellows

The casting process is a pain - we had porosity issues last time, and the molds are fiddly. But the bend range is substantially better. With bellows chambers we get near 90 degree deflection, which means we can grip oddly shaped objects without needing articulated fingers. The passive stiffness is also more predictable once you dial in the wall thickness.

Cost-wise, material usage is higher because you're making thick-walled cylinders, but the payoff is precision. And I'm getting better at the casting - third time round should be more reliable.

## Fin ray

Tom's keen on this and [[Fin Ray gripper]] has the passive compliance baked in from first principles. The appeal is obvious: simpler geometry, fewer mold iterations, and TPU printing is straightforward. We could have a prototype in days.

The problem is bend range. Fin rays give you maybe 40-50 degrees before you hit the geometric limit, and that's not enough for the payload targets we're chasing on [[v3 plan]]. Also the strain distribution is less uniform - stress concentrates at the base.

| Dimension | Bellows | Fin ray |
|-----------|---------|---------|
| Max bend | ~90° | ~45° |
| Casting difficulty | High | Low |
| Predictability | High | Medium |
| Grisp range (objects) | Wide | Narrow |

## Verdict for now

Going with bellows for v3. I know it's more work on the casting side, but the bend range justifies it - we need that for the [[v3 plan]] payload demo. I'll start with a smaller batch to dial in the process before committing to three fingers. Also considering [[手指材料选择]] - maybe Ecoflex core with Dragon Skin outer for durability, though that adds a layer of complexity.

Tom can explore fin ray in parallel if he wants. Might be useful for a smaller gripper later, or if we pivot design.
