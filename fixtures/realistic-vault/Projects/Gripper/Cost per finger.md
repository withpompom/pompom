---
tags:
  - project/gripper
  - money
---

Worked out the actual cost per finger today. It's messy.

## Materials

From [[Parts list v3]], the silicone (Dragon Skin 10) comes to about £3.50 per finger, assuming reasonable yield. Print filament for the mould and core pin: maybe £1.20 at current rates. Tubing and fittings for the pneumatic circuit are shared across all four fingers, so I'm allocating roughly £2 per finger for that portion. On paper: £6.70.

Add labour and overhead (electricity, compressed air, the pump runtime), and it creeps to around £9 per finger in direct materials.

## Failures

Then there's [[浇注失败记录]]. Three batches in a row didn't work. The first had too many bubbles trapped in the webbing, second didn't cure properly (temperature issue in the lab that night), third tore on demould. That's three fingers worth of silicone and filament in the bin: another £20 gone.

There's also the learning curve. Mould design iterations, test prints that didn't fit, a few pressure sensors I killed debugging the circuit. Probably another £10-15 in incremental waste.

## Per-gripper estimate

| Item | Cost | Notes |
|------|------|-------|
| Silicone + filler | £14 | 4 fingers |
| Print filament (moulds, cores) | £4.80 | 4 fingers |
| Pneumatics per finger | £8 | tubing, fittings share |
| Solenoid valve (shared) | ~£3 per finger | amortised |
| Direct subtotal | £29.80 | |
| Failed attempts (amortised) | ~£15-20 | ||
| **Total per gripper** | **~£45-50** | |

Given [[Budget Q2]] is tight and I've only got £420 left, I need to either get the failure rate down or stop building v3 prototypes. Dr Okafor said not to overspend. Think I should focus on getting one good gripper done rather than iterating three times. Talk to Priya and Tom about what's actually broken with the current design.
