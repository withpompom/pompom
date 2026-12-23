---
id: atekhbnc65
tags:
  - project/gripper
  - hardware/3d-printing
---

## Settings that work

0.12 mm layers, 0.4 mm nozzle. Slow it down - 30 mm/s for perimeters, 40 for infills. This takes forever but the walls come out clean enough for the silicone casting process. 100% infill on anything under 2 mm thick otherwise it collapses when we pour.

Bed temp 80 C, hotend 240 C on the Prusa. Let it sit for 15 mins after levelling. The bed adhesion is still temperamental but PEI + isopropanol before each print helps.

## Surface finish

The PETG layer lines were marking the silicone during cure - the resin picks up the texture and it's visible on the castings. Tried vapour smoothing with acetone on a test piece: sat it in a sealed container with acetone vapour for 2 hours. It worked, surface got smoother, but also slightly warped the geometry by 0.3-0.5 mm. Not acceptable for the gripper fingers where we need tolerances tight.

> [!tip]
> Next batch: follow [[Tom 的 print 经验]] - he says lower temperature PETG reduces layer roughness. Worth trying 235 C instead of 240.

Check [[Silicone casting recipe]] for degassing times - the moulds need to be very smooth going in or the trapped air bubbles get worse.

| Experiment | Result | Notes |
|---|---|---|
| 0.12 mm layers | Good | Standard for us now |
| Acetone vapour 2 hr | Smoother but warped | -0.5 mm shift in XY |
| Higher infill | Necessary | 100% on thin walls |

## Warping on the big mould

The 180 x 120 mould warped about 1 mm across the length. Partly the acetone, partly just the size. Let it cool fully on the bed before removing - took 3 hours but reduced warping to under 0.5 mm on the next one. Also reduced bed temp to 75 C for the large prints.

Need to redesign the support structure, the supports are leaving deeper marks than the PETG itself. Might go back to raft only.
