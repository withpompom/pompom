---
date: 2026-05-07
attendees: [Qiao Lin, Wei, Marta]
---

Ran pneumatics review with Priya and Tom today. The soft gripper fingers from [[2026-05-04 Gripper sync moulds]] are ready for testing, so we needed to nail down the actuation.

## Pressure tests

40 kPa gives decent grip strength - we can lift a 500g weight reliably and the fingers curl to about 70% closure. This is within the 80 kPa limit we agreed on back in [[2026-03-20 Gripper sync]]. Tom ran it up to 55 kPa to see if grip improves further, but diminishing returns and the silicone gets stressed. Sticking with 40 kPa as the operating point.

The issue is our pump. It's loud - really loud, like a dentist's drill in the lab. When Dr Okafor walked past he didn't say anything but made a face. Priya found a smaller displacement pump that should give us 40 kPa at half the noise, lower power draw too. Need to check if it fits in the existing manifold bracket.

## Leaks

Found two slow leaks in the tubing joints - one at the pressure regulator inlet, one where the feed splits to the three fingers. Tightened both fittings by hand and the regulator one stopped, but the splitter joint still weeps. Tom thinks it's a ferrule issue. We need proper PTFE tape wrapping or just replace that joint connector entirely.

- [x] Confirm pressure range with 40 kPa setpoint
- [ ] Order smaller pump and test fit
- [ ] Replace splitter joint connector
- [ ] Measure acoustic output before/after pump swap
- [ ] Check regulator for calibration drift

## Next steps

Waiting on Wei to finish the finger geometry optimisation - once that's solid, we can run endurance tests on the new pump setup. If the smaller pump works, we should be able to run benchtop demos without everyone complaining about the noise.

#work/meeting #work/gripper
