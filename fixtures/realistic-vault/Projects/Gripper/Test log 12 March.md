---
tags:
  - project/gripper
version: v2
---

## Setup

Ran the full pressure sweep on v2 today with the rig set up in the usual way - Instron with the 50 N load cell, actuating against a flat steel plate. Three fingers, fresh cast from the same batch. Pressure from 20 kPa up to 80 kPa in 10 kPa increments, holding each step for 30 seconds before recording the force. Room temp about 18°C. Used the new regulator that Marta calibrated last week.

## Results

| Pressure (kPa) | Mean force (N) | Std dev |
|---|---|---|
| 20 | 2.3 | 0.14 |
| 30 | 3.8 | 0.19 |
| 40 | 5.1 | 0.22 |
| 50 | 6.4 | 0.18 |
| 60 | 7.9 | 0.25 |
| 70 | 9.2 | 0.31 |
| 80 | unstable, aborted |

Linear relationship up to 70 kPa, which is good. But at 80 kPa the readings started bouncing all over - lost pressure control and the finger felt soft again. Pressure gauge was flickering. Killed it before damaging anything.

## Notes

Clearly a leak developing. Checked the fingers after - one of them is definitely losing air. Traced it to [[Leak at finger base]]. The silicone tube creeps back from the barb fitting under pressure. This is what happened with some of v1 tests too, so not a surprise, but [[v2 design changes#Still bad]] didn't fix it like I'd hoped.

Need a better mechanical interface. Options: larger barb, glued connection (but then can't iterate quickly), or redesign the base plate to clamp the tube. Talk to Priya about what she's tried on other projects. Also need to check if this batch of tubing is different - it feels softer than before.

Useful data up to 70 kPa at least. The force scaling is exactly what the model predicted, which is pleasing.
