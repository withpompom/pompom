---
id: 6s44zwkz31
version: v2
status: draft
---

# Finger geometry sketch

## Cross-section

Four chambers in v2, stacked vertically. The two outer ones (top and bottom) are 3.5 mm tall each, middle chamber is 4 mm, and the tip chamber is only 2 mm. This shorter tip chamber is deliberate - we need less volume there to generate higher pressure faster for grasping, and it keeps the actuator response snappier. The full 14 mm width gives us enough lateral rigidity that we're not fighting sideways bending as much as v1.

See [[v2 design changes]] for the full list of improvements. The 2.5 mm outer wall is the main one here - much better than the 1.8 mm before.

## Wall thickness

2.5 mm outer wall all around. Marta was right to push back on 2.3 mm; at that thickness we saw micro-tearing at the seals during pressure cycling. The inner side is ribbed now (per v2 spec), which actually helps distribute stress during bending. The septum between chambers is 1.2 mm, which feels tight but Priya's FEA says we're safe up to 0.6 MPa.

One thing I'm still uncertain about: whether the rib pattern should vary by chamber, or stay uniform. Uniform is simpler to fabricate, but the top chamber does more actual work.

## Open questions

The tip chamber geometry ties into [[为什么 finger 会 buckle]] - we're still seeing lateral buckle under load even with thicker walls. Probably the rib spacing; need to run that test again with tighter spacing on the middle section.

Also: should the tip chamber taper, or stay rectangular? Tapering would smooth the pressure gradient but adds mold complexity. Ask Marta about feasibility before the next iteration.

#project/gripper #hardware
