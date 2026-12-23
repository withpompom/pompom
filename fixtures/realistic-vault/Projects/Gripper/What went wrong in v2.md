---
id: mjr4p4rc3d
version: v2
status: done
---

## Timeline

Started v2 build mid-September after [[v2 design changes]]. The plan was simple: thicker walls, better ribbing, one inlet. Spent two weeks on the mold and casting setup. First finger cast came out on 3 October, looked decent, but we should have stopped and checked everything. Instead I rushed into full assembly. By mid-October we had three fingers bonded and ready for pressure testing.

First issue appeared at 65 kPa on the 18th. The one at the finger base [[Leak at finger base]]. I thought it was just the barb fitting, so I redid the tube seating twice, wasted a whole afternoon. It wasn't the fitting. Then came the delamination reports around cycle 150-200, and by week three of testing the silicone ratio mistake blew up the whole schedule. That was a bad weekend.

![[gripper-v2-sketch.png]]

## Leaks

The [[Leak at finger base]] is real and systematic. We're losing pressure at about 70 kPa in all three fingers. The barb fitting is undersized, we used an M6 but the wall thickness at the base is only 2.3 mm, so there's not enough grip. The silicone also creeps under pressure. When you release and re-pressurize, the creep is still there and the seal gets worse.

Priya's idea to use a larger diameter tube with a thermal insert is sensible. Tom mentioned a compression fitting instead, which would cost more but is bulletproof. I think we go with the thermal insert first, cheaper to prototype and we can iterate fast if it fails.

The second issue is that I wasn't careful enough with the inlet hole. Should have used a tapered needle to cast it, not a straight one. The sharp edge traps air. We can post-process that for v3.

> [!warning]
> Do not skip the tube fitting check. Pressure test each finger independently before full assembly. Catches these early.

## Delamination

This one hurt. Around cycle 160-200 we started seeing the strain-limiting layer peel away from the main body. It's not catastrophic but it's progressive, and once it starts the finger loses its shape control.

The [[Delamination|delamination]] happened because the adhesive bond between the fabric layer and the silicone wasn't strong enough. We used a thin coat of silicone primer but didn't wait long enough between layers, and the fabric wasn't plasma-treated. The silicone shrinks as it cures and the fabric doesn't, so shear stress builds up at the interface.

For v3 we need to: (1) plasma treat the fabric before bonding, (2) use a proper silicone primer and let it cure fully, (3) check the cure time more carefully, we were rushing because of the schedule. Wei suggested pre-stretching the fabric slightly to match the silicone shrinkage, which I'll try.

The real lesson here is that I skipped material validation because I was pushed to move fast. Should have done a small test batch first.

## Buckling

The finger buckles inward under load at around 90 kPa. The ribbed inner side should prevent this but it's not working as intended. The ribs are 1.2 mm tall, which isn't enough. Under side load the whole structure flexes and the ribs just bend with it.

We need either taller ribs (1.8-2 mm) or a different internal structure. Marta mentioned that adding a thin steel wire along the neutral axis could work, but that complicates manufacturing. I think taller ribs first, then reassess.

The [[v2 design changes]] gave us better bending but worse lateral stiffness. We traded one problem for another. #project/gripper

## Lessons

- Never skip independent component testing. Should have pressure-tested each finger in isolation before assembly.
- The silicone ratio error (I mixed 10:1 instead of checking our usual 100:10 by mass) cost a whole weekend and two finger sets. Check with a scale, not memory.
- Material compatibility matters. Fabric + silicone + adhesive is a system. Test the interface early.
- The schedule pressure led to corner-cutting on curing times and validation. Next cycle I push back harder if we're rushed.

[[v3 plan]] is more ambitious but I'm building in proper test gates. We're doing fabric strain limiting instead of the silicone layer, which should help with delamination. Going to three fingers and aiming for 500 g payload at 60 kPa. Need to nail the leak and buckling fixes first.

#hardware
