---
id: q2y2fx98rt
tags:
  - project/gripper
  - hardware
version: v2
---

# Burst pressure test

## Setup

Used the pneumatic test rig with individual finger samples mounted vertically. Applied pressure in 5 kPa increments, holding at each step for 30 seconds to check for leaks before continuing. Monitored with a digital gauge (±1 kPa). Tested three samples of the 2.5 mm wall thickness fingers to failure. Temperature stable at 21°C.

![[gripper-v2-sketch.png]]

## Results

| Sample | Burst pressure | Notes |
|--------|-----------------|-------|
| F1 | 108 kPa | Clean rupture |
| F2 | 112 kPa | Slow leak first |
| F3 | 109 kPa | Sudden failure |

Mean burst pressure 109.7 kPa. Consistent results across samples, which is reassuring for design. Thinner wall than the v3 prototype, so expected lower threshold. Worth comparing against the performance we got with the v3 - [[Test log 2 April]] shows we're working with much lower pressures in actual use, so this safety margin is adequate.

## Where they fail

All three ruptured at the base of the finger, right where the tube inlet meets the chamber. The failure mode is always circumferential splitting just above the barb fitting. This is the weak point - stress concentration from the geometry change and also where the silicone is stretched thinnest during the moulding process.

This correlates with the [[Leak at finger base]] issue we've been seeing. The base is clearly the problem area. Need to either redesign the inlet to have a smoother transition, or increase wall thickness locally. Could try a tapered section rather than the sharp step, or embed a reinforcing ring. Will discuss with Okafor about v4 mould modifications - don't want to go much thicker overall as it affects compliance, but local reinforcement might be the answer.
