---
status: done
version: v2
---

## Geometry

The ribbed inner surface is the main structural change. v2 keeps the same outer profile as v1, but I've added seven ribs running the length of the chamber interior. They're 0.8 mm tall, spaced 5 mm apart. The ribs should guide the bending motion more evenly and reduce stress concentration at the thin spots where v1 failed. When I cut open the v1 prototype after 300 cycles, [[Gripper v1 teardown]] showed the outer wall had thinned to under 1 mm in places, and the base plate was flexing badly. The ribs won't prevent thinning over time, but they should distribute load better.

## Wall thickness

Increasing the outer wall from 1.8 mm to 2.5 mm is the conservative fix. That's about 40% more silicone, which sounds wasteful but the material cost is negligible. More importantly, the thicker wall means the chamber stays more circular under pressure and resists creep. The base plate is now a rigid 3 mm PETG disc instead of 2 mm, properly keyed into the mould. I learned this from [[Mould print settings]]: higher infill and proper supports matter. The 0.12 mm layer lines on the old base were transferring to the silicone surface during casting.

| Component | v1 | v2 | Notes |
|-----------|----|----|-------|
| Outer wall | 1.8 mm | 2.5 mm | Main wear point |
| Inner ribs | None | 0.8 mm × 7 | Load distribution |
| Base plate thickness | 2 mm | 3 mm | Flex was the problem |
| Air inlets | 2 | 1 | Easier to seal |

## Inlet and tubing

We've gone from two separate 4 mm inlets to a single centrally-placed 6 mm inlet with a T-junction inside the base. This simplifies assembly and leak testing, and the single port is easier to seal properly. Marta thinks we can use a barbed fitting now instead of that messy adhesive approach.

## Still bad

The ribbed geometry is untested. I'm worried about the ribs acting like stress risers if the silicone doesn't cure evenly. Need to do thermography and cycle testing before committing to manufacture. Also haven't solved the connector creep issue yet.

#project/gripper #hardware
