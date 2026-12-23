---
id: frv751kxj9
tags:
  - project/gripper
  - hardware
---

# Hysteresis in finger bend

## Observation

Tested the soft finger with step inputs from 0 to 80 kPa and back. Bend angle vs pressure shows a clear hysteresis loop - inflation path sits about 3-5 degrees ahead of deflation across the range. Most pronounced around 40-60 kPa. This is problematic for repeatability, especially if we want the gripper to hold objects at stable angles.

Measured with the potentiometer on the joint. Used [[传感器标定]] protocol so the pressure readings should be reliable (within 1.5% error). The angle sensor is less precise but the loop is clear enough that sensor noise isn't masking the effect.

Likely causes: material hysteresis in the silicone, friction in the tendons, and air trapped in the finger during deflation. The finger doesn't fully return to zero angle even after venting to atmosphere.

## Rough model

Treating the system as a nonlinear spring with memory. If $P$ is pressure and $\theta$ is bend angle, the relationship on inflation differs from deflation:

$$\theta_{\text{inflate}} = a P + b P^2 + c$$
$$\theta_{\text{deflate}} = a P + b P^2 + c - \Delta(P)$$

where $\Delta(P)$ is the hysteresis offset, roughly $\Delta(P) \approx 3 + 0.05 P$ for our range.

The lag suggests a first-order dynamic term might also help, but keeping it simple for now.

## Compensation idea

Build hysteresis into the controller on [[Control loop]]. When pressure is rising, use the inflate curve; when falling, use the deflate curve. The microcontroller can track whether we're in a rise or fall phase and select the lookup table accordingly.

Also: bleed air more slowly during deflation - add a small vent orifice to reduce trapping. This should shift the deflate curve closer to inflate.

Need to test whether the hysteresis changes with object load or gripper orientation. Suspect it might. Run systematic characterization next week if Tom finishes the test rig.
