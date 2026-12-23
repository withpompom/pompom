---
id: 34bzmqnj7x
tags:
  - inbox
---

## Pneumatic

Pneumatic actuation is the simpler path mechanically. A single solenoid valve and air line feed all fingers, or one per finger for independent control. The response is fast when you just need on/off – maybe 50-100 ms to full closure depending on line length and chamber volume. Force scales predictably with pressure: roughly $F = P \cdot A$ where $P$ is gauge pressure and $A$ is the effective area of the finger chamber. For our target of 500 g payload at 60 kPa, the math works out if we design the finger geometry carefully.

The main problems: pressure ripple and control granularity. Pneumatics give you binary or proportional valve control, which means jerky motion unless you spend a lot on a proportional valve (expensive, slow response anyway). The air compressor in the lab is noisy and doesn't run at constant pressure – we'd need a regulator circuit and buffer tank, which takes space. Also, if a fingertip gets stuck on an object, the pressure just stays high and the motor draws more current. No real feedback without adding separate pressure sensors to each finger, which defeats the point of simplicity.

Priya mentioned she used pneumatics on her previous project and spent weeks tuning the valve timing. Not keen to repeat that.

## Tendon-driven

Tendon actuation – running cables through the finger and pulling from a motor at the base – gives finer control. A servo motor or stepper can modulate force by current, and you get direct proportional response. The finger bends smoothly under load. Best part: when the finger hits resistance, you feel it immediately in the motor torque. That's your feedback. You can tune a PID loop on motor current and get graceful, compliant grasping without needing IMUs in every fingertip.

The complication is friction and routing. You need smooth channels for the tendons to slide through without binding. See [[tendon routing idea]] – the idea of running the cable through a printed spine channel with low-friction PTFE or similar is worth testing. Start with fishing line and a prototype channel before committing to carbon fibre tendons and bearing pulleys.

Tendon-driven fingers also scale naturally to multiple independent tendons per finger – one for flexion, one for extension – which opens up more dexterous control. For now we'd use flexion only with a spring return, but it's there if we want it later.

Range of motion is limited by the tendon path length, not air volume, so you get better predictability. And no compressor noise.

## Comparison

| Aspect | Pneumatic | Tendon-driven |
|--------|-----------|---------------|
| Response speed | ~50-100 ms | ~20-50 ms (servo dependent) |
| Force feedback | Indirect (pressure sensor needed) | Direct (motor current) |
| Control granularity | Proportional valve needed for smooth | Native to motor PWM |
| Friction losses | None (air) | Significant (tendon routing critical) |
| Infrastructure | Compressor, regulator, solenoid | Servo motor, gearbox, pulley |
| Scaling to dexterity | Hard (independent pressures) | Easy (multiple tendons) |

On paper, tendon wins on control and feedback. But tendon-driven systems are pickier about mechanical tolerance. The channel has to be smooth – see [[soft gripper silicone shore hardness]] for notes on the casting quality we need. If the silicone has voids or rough edges, the fishing line shreds. And the geometry of the finger cross-section matters: too narrow and the tendon rubs the walls; too wide and you waste material.

$$ \text{Effective stiffness} = \frac{k_{\text{spring}} \cdot k_{\text{tendon}}}{k_{\text{spring}} + k_{\text{tendon}}} $$

The spring return stiffness and tendon routing combine to set the finger's apparent stiffness during grasping. We need to iterate on this.

> [!tip]
> Run the fishing line prototype in parallel with mould design. Don't wait for perfect silicone channels before testing tendon friction. Use a printed PLA channel first – it's rough but will tell us if the routing path itself works.

## Decision for now

Going tendon. For [[v3 plan]], we commit to tendon-driven fingers with a servo motor per finger (or one motor with a distributing gearbox – TBD). The payload target of 500 g is more achievable with feedback control than open-loop pneumatics.

Risks: friction in the channel, complexity in the electronics. Mitigation: test [[tendon routing idea]] early, and lean on the simpler geometry we're using in the bellows structure – see [[Bellows vs fin ray#Bellows]] for why we went that way.

Need to update [[Soft gripper project plan]] with motor selection and channel design timelines. Tom should start on the servo mount bracket next week.
