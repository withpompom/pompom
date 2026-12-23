---
status: decided
---

## Requirements

The soft gripper needs consistent pressure control across the actuation range. We're targeting 0-1 bar for the silicone chambers, which means we need something that can:
- resolve pressure changes of maybe 0.05 bar or better (so we don't lose fine control in the learned world model's predictions)
- respond within ~100-200 ms when the model issues a command
- not drift or oscillate once we hit a setpoint

Dr Okafor wants v3 ready by mid-Q2, which means the regulator choice has to be locked in soon so we can integrate it with [[Control loop]] design. The microcontroller will be running at 200 Hz, so we need something that plays well with fast feedback.

#project/gripper #hardware

## Candidates

Three realistic options:

1. **Manual proportional needle valve** (SMC AK2000 type)
   - Cost: ~£80-120
   - User manually adjusts via knob; no electronic feedback
   - Resolution: depends on hand steadiness, maybe 0.1 bar
   - Response: instantaneous mechanically, but useless for closed-loop

2. **Electronic proportional pressure regulator** (Festo VPPM or similar)
   - Cost: £250-350
   - Takes 4-20 mA command signal, outputs proportional pressure
   - Resolution: 0.01 bar or better
   - Response time: 50-100 ms typical
   - Valve spool position feedback built in
   - Needs 24V supply

3. **Cheap on-off solenoid regulator** (0-1 bar, aliexpress type)
   - Cost: £15-30
   - Basically a solenoid valve with integral relief spring
   - Resolution: poor without active control (maybe 0.3 bar)
   - Response time: 20-50 ms switching, but bang-bang only
   - Needs 12V coil, simple switching

The manual valve is out immediately - we need electronic control for the world model to work.

## Bench numbers

I tested the electronic proportional and the cheap solenoid over two weeks with the test rig. Hooked them both to the same silicone chamber, same sensor (IFM PNI100), and logged 5 Hz data while stepping through commands.

| Metric | Proportional regulator | Cheap solenoid + bang-bang |
|--------|------------------------|---------------------------|
| Cost | £300 | £25 |
| Resolution (steady state) | 0.01 bar | 0.08 bar |
| Response time (10-90%) | 85 ms | 35 ms |
| Overshoot | <5% | 15-25% |
| Settling time (to ±0.05 bar) | 150 ms | 280 ms |
| Supply voltage | 24V | 12V |
| Repeatability (10 cycles) | ±0.02 bar | ±0.06 bar |

The proportional regulator is smoother and the resolution is definitely better. But the cheap solenoid surprised me - with proper bang-bang on [[Control loop]], we can get it down to ~0.08 bar resolution and 280 ms settling. That's not great, but it's within the model's uncertainty anyway (Tom's been saying the gripper mechanics introduce noise at that level).

> [!warning]
> The cheap regulator's relief spring drifts with temperature. I saw 0.15 bar shift over 45 minutes as the lab warmed up this afternoon. Proportional regulator has active compensation.

Given [[Budget Q2]] - we have about £420 left after consumables, and [[Parts list v3]] already budgets the pump and solenoid valves - the proportional regulator would eat most of that buffer. Dr Okafor was clear about not overspending.

## Decision

Going with the cheap solenoid for v3. Here's why:

The resolution gap (0.01 vs 0.08 bar) sounds big, but the silicone chambers themselves have friction and compliance that blur out commands finer than 0.05-0.1 bar anyway. And 280 ms settling is slow, but the model will learn around it - these kinds of delays are baked into the training data.

Cost matters. We can prototype with the cheap regulator, see how the learning actually performs, and justify upgrading to proportional later if we hit a wall. Right now it feels like gold-plating for an unproven setup.

The bang-bang control loop will need anti-windup and careful tuning (probably need to fiddle with hysteresis), but that's 200 Hz software. Tom and I can iterate on that faster than we can re-order parts.

## Still unsure

The temperature drift bothers me. If the lab gets cold in winter or if we're running long experiments, the effective setpoint will creep. We could add a small heater shroud around the regulator, or just log ambient temp and post-correct in software. Haven't decided which is less hacky.

Also: once we start running actual gripper experiments with the world model, we might find that 280 ms is actually too slow for the feedback loop. The model will see stale sensor readings. That's the real risk. If that happens, we're ripping this out mid-project.

Keep the proportional regulator on the shelf for now. Set a milestone: if settling time is the blocker by end of Q2, we swap it in and absorb the cost.
