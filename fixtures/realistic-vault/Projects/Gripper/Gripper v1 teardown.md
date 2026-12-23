---
tags:
  - project/gripper
  - hardware
status: done
version: v1
---

# Gripper v1 teardown

## What I saw

Opened up v1 after 300 cycles yesterday. The outer chamber wall has thinned to under 1 mm in places, especially near the fingertip where it's most flexed. You can see the stress lines in the silicone, almost translucent where the wall is thinnest. The real surprise: the 3D-printed ABS base plate flexed noticeably during the test runs. There's a permanent bow to it now, about 0.8 mm in the centre. This means the plate isn't as rigid as the CAD assumed, which changes how the air distributes through the channels.

Also found small cracks starting at two of the three mounting holes. The stress concentration there is worse than expected.

> [!warning]
> The chamber wall degradation accelerates non-linearly. Wear gets faster as the wall thins and can no longer dampen vibration.

## Likely causes

The thinning is almost certainly from cyclic stress and material creep. Each cycle flexes the wall, and silicone doesn't fully recover. Over 300 cycles the cumulative strain adds up. The wall thickness of 1.5 mm was too optimistic for this duty cycle.

The base plate flexing is partly material choice (ABS isn't stiff enough here) and partly geometry. I didn't account for the distributed load properly when modelling.

[[Delamination]] might also have contributed. If the strain layer separated early, the outer wall loses internal support and thins faster. Need to check the bonds under the microscope.

## Carry over to v2

For [[v2 design changes]], we're going to 2.5 mm on the outer wall and adding ribs on the inner side to increase bending stiffness without adding mass. The base plate is now being milled from aluminium instead, which should be rigid enough. Also switching to a single air inlet instead of two - simpler to seal properly and fewer stress points.

Need to revisit the mounting holes too. Larger radius on the corners or a reinforcing ring.
