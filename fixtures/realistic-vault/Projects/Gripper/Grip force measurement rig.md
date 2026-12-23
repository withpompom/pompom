---
tags:
  - project/gripper
  - hardware
status: in progress
---

# Grip force measurement rig

## Why

Need actual numbers for how much force the soft gripper applies. Right now everything is guess work - can we hold an egg without crushing it, can we lift a mug reliably. The learned model needs ground truth. Talked to Priya about this last week and she said load cells are cheap enough now, why not just build it. She's right. Started sketching on a Sunday afternoon, seemed straightforward enough.

The gripper has five fingers and they don't all press equally. If I can measure each one separately, I can feed that back into the control loop. Might fix the asymmetry problem that showed up in the last round of grasping trials.

## Parts

| Item | Spec | Source | Cost |
|------|------|--------|------|
| Load cell | 500 g capacity, 1 mV/V | RS | £18 |
| DAQ module | USB, 16-bit ADS1115 | ebay | £8 |
| 3D printer | Prusa in the lab | - | - |
| Aluminium rod | 6 mm diameter, 150 mm length | stock | - |
| Acrylic sheet | 3 mm, for backing plate | stock | - |

Ordered five load cells so I can measure all five fingers at once. Took a while to find ones that weren't industrial overkill. The 500 g range is tight but should work - the soft material already distributes pressure quite well.

For the holder, designing something that clamps the load cell vertically and lets the gripper finger press down on it cleanly. Needs to be rigid enough that the measurement isn't wobbling all over the place. Thought about 3D printing the whole thing but that's asking for trouble with flex. Better to use printed parts only for the quick-change adapters and the gripper contact surface.

- [x] Order load cells and ADC module
- [ ] Design holder CAD (half done)
- [ ] Print adapters
- [ ] Wire up first sensor

## Build

Got the load cells in yesterday. They're tiny, which is good for space but means the connectors are finicky. Soldered the first one to a short cable - took three tries because the solder kept bridging.

The holder is coming together. Basic idea: acrylic backing plate bolted to the optical bench, then a vertical 6 mm rod that slots through a 3D-printed guide, with the load cell mounted at the top on a quick-change adapter. Gripper sits above and presses down. Gravity + finger closing pressure = total load on the cell. Simple.

Printed the first adapter yesterday evening. It's a little cup shape that the finger presses into, with the load cell sitting inside. Rough surface finish but functional. Might print v2 if the geometry isn't quite right.

Got the DAQ module working with a quick Python script. Reading at 10 Hz for now. Plan to bump that up to 100 Hz once I understand the noise floor.

## Calibration

This is where it gets fiddly. The load cell is already factory-calibrated roughly, but needs checking against known weights. Found the small precision weights in the cabinet next to the autoclave - 100 g increments, should be good enough.

Basic procedure: apply known weights, record the sensor output, fit a line. See [[传感器标定]] for the full method from last time with the pressure sensors - same principle here, just different hardware.

Proper checklist at [[Calibration todo]] because I always forget something stupid like remembering to zero the sensors first.

The environment matters. Temperature drift will shift the baseline. Need to record room temperature during each measurement run and do the calibration in the same part of the lab where the gripper sits.

- [ ] Hang weights from 100 g to 500 g in 50 g steps
- [ ] Record at least five readings per weight
- [ ] Fit linear regression
- [ ] Check residuals for systematic errors
- [ ] Temperature log

## First results

Got preliminary data yesterday. Five runs with increasing weight on one finger.

The linearity is okay - R² around 0.98 - but there's noise. When I load 300 g, the reading bounces ±15 g. Part of that is probably the hanging rig vibrating (the loop isn't stiff), and part is real sensor noise.

After filtering, it's more like ±5 g, which is acceptable. Not great, but workable for a first pass.

The weird thing: the zero point drifts. Started at 0 mV, but after an hour it had crept to +2 mV. Might be temperature (the lab was warmer yesterday afternoon) or the solder joint being finicky. Need to let it equilibrate longer before trusting the baseline.

Also did a very rough test with the actual gripper - [[Test log 2 April]] has the details, but basically it worked. One of the fingers lagged behind the others by about 50 ms, which explains some of the asymmetry we've been seeing. That's a software thing, controllable.

Next: repeat the calibration with better temperature control, measure all five fingers simultaneously, then integrate into the closed-loop controller. After that, real grasping tests.
