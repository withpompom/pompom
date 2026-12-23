---
tags:
  - project/gripper
status: idea
---

# Slip detection idea

## Idea

Been thinking about slip detection without adding a full tactile skin. The pressure chamber should already give us information if we look at the right signal - oscillations in the pressure readings during contact might be enough. Objects vibrate slightly as they slip, especially with textured surfaces. Could also track motion of fiducial markers on the fingers with the gripper camera.

Avoids the complexity of [[Wei tactile idea]] - those camera layers are clever but the geometry gets awkward. We already have pressure sensors from [[Pressure sensor choice]], so use what we have.

Sam mentioned it's similar to how you can tell something's slipping in your hand before you see it move. The high-frequency noise in pressure is the signal we're throwing away now.

## What signal

Small oscillations in the chamber pressure at frequencies maybe 50-200 Hz? Need to sample the MPX5100 faster than we currently do. Could also run optical flow or just track the marker centroids frame-by-frame - slipping has a characteristic pattern of increasing velocity in the contact direction.

Combine both: pressure oscillations + marker drift. Redundancy might help with false positives. The latent space in our world model could learn this as a slip classifier, though we'd need actual slip labels for [[Tactile slip dataset]].

## Problems

- Haven't validated that pressure oscillations actually correlate with slip. Could be noise from the pump or cables.
- Sampling rate on the pressure ADC is probably too low right now. Need to check the datasheet.
- Marker tracking fails if the object rotates or if lighting changes. Hackney's grey afternoon light is not ideal for this.
- Need labeled data. Collecting real slips is tedious - objects either slip cleanly or they don't, hard to get partial slips.
- Integration with the world model is another thing - feeding high-freq pressure data into [[Tactile in the world model|tactile]] encoder might be noisy, and we're already concerned about sensor drift.

Worth prototyping on the bench first before committing to a dataset collection run.
