---
date: 2026-03-20
attendees: [Qiao, Tom, Wei, Marta]
---

# 2026-03-20 Gripper sync

First proper sync for the soft gripper project. Got through the three finger designs without too much arguing, which is progress.

## Designs

Compared the three prototypes:

| Design | Actuation | Pros | Cons |
|--------|-----------|------|------|
| A (chambers) | pneumatic | simple geometry | pressure distribution uneven |
| B (spiral) | pneumatic | more uniform | harder to manufacture |
| C (hybrid) | mixed air/cables | good compliance | more complex control |

Went with B as the baseline. It's more work but the fingertip contact should be better for manipulation tasks. Wei thinks she can model the spiral geometry in FEA by end of month.

## Constraints

Fixed the pneumatic pressure limit at 80 kPa max. Anything higher and the silicone starts to fail too quickly; 80 gives us a reasonable safety margin and matches what Priya found in her tensile tests. This constrains the grip force, obviously, but it's what we have to work with.

- [x] Confirm pressure spec with Dr Okafor
- [ ] Update the CAD with 80 kPa constraint notes
- [x] Check if 80 kPa is enough for the manipulation tasks we care about

Marta will order the silicone (we're using Smooth-On Dragon Skin, Shore 00-30 for the first batch). She's getting quotes from three suppliers; should be sorted by early April.

## Next steps

- [ ] Wei to run FEA on spiral design
- [ ] Tom to set up the casting bench
- [ ] I need to spec the mould material before we commit to anything

The moulds are going to be the bottleneck. Thinking resin or 3D printed nylon, but we need to test cure time and material durability. Will circle back on this at the next sync - see [[2026-05-04 Gripper sync moulds]].

#work/meeting #work/gripper
