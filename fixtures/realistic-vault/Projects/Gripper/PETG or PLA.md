---
tags:
  - project/gripper
  - hardware/3d-printing
---

PETG has been noticeably better for release. The silicone just slides off without sticking to the surface, even with minimal mould release agent. PLA needs aggressive use of [[Mould release]] - the Smooth-On stuff has to be applied twice and left to cure properly or the finger tears on demoulding. I think it's the surface texture. [[Mould print settings]] showed that PETG's layer lines are less pronounced after vapour smoothing, which probably helps silicone flow away cleanly. #project/gripper

The problem is v3's larger base warps badly in PETG. The edges curl up after about 12 hours, especially near the corners. It's not consistent - sometimes one corner lifts more than another. With PLA the warping is minimal, which is frustrating given how much easier the release would be.

Tom suggested trying a brim and a much slower first layer when we print the next iteration. He's had success reducing warping on large PETG parts that way - slower print speed on layer 1, maybe 15-20 mm/s, and let the heated bed do more work before the nozzle starts moving laterally. [[Tom 的 print 经验]] notes he's also been reducing extrusion temperature slightly on PETG moulds which cuts stringing without affecting surface quality. Worth testing both together.

## Release behaviour

PETG releases cleanly. Silicone demoulds in one piece without tearing. PLA requires careful mould release prep.

## Warping

v3 base warps badly in PETG - edges curl after setting. PLA stays flat but then we're back to the release problem.

## Plan

Print v3 in PETG with Tom's suggestions: slow first layer (15-20 mm/s), wide brim, slightly lower extrusion temp. Monitor corners during print. If warping still occurs, might need to trial a heated chamber or print the base separately in PLA and mould the rest in PETG. Need to decide before ordering more silicone.
