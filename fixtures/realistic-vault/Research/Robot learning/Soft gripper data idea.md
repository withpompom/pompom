---
id: 7w2w2ce82z
tags:
  - idea
  - research/robot-learning
---

# Soft gripper data idea

## Why

The soft gripper's state is not visible in RGB alone. Finger deformation is crucial for learning manipulation, but if we only give images to the policy, it has to infer everything from visual markers and context. With explicit proprioceptive signals we can make the learning much cleaner. Especially for contact-rich tasks like assembling small parts or adjusting grasp force without damage.

Related to [[Gripper deformation as latent state]] - instead of hoping the world model discovers this structure, we can hand it directly.

## What to log

- Pneumatic pressure: all channels (independent actuators), sample at 50 Hz minimum. Firmware already reads this, just need to save the stream.
- Finger deformation: use the [[Finger tracking camera]] (60 fps USB camera on the fingers) to track retroreflective markers or paint dots on each finger segment. Reconstruct 3D positions offline or estimate bending angles per finger.
- Sync: timestamps across pressure log, deformation camera, and main [[Teleop data collection setup]] RGB camera. This is annoying but doable with frame numbers.
- Sample alongside RGB at teleoperation time, then use all three as input channels to the policy. Think of it as adding proprioception to a visuomotor model.

Relates to [[Tactile in the policy input]] for sensor fusion ideas.

## Risks

- Marker tracking will fail when fingers occlude each other or press against objects. Need robust filtering or to accept gaps.
- Pressure sensor calibration drifts. Must recalibrate before each session.
- Extra hardware complexity in the gripper itself. Check [[Gripper CAD revision log]] before adding mounts.
- 50 Hz pressure + 60 fps camera will be messy to sync in post. May need hardware trigger.

Tasks:
- [x] Check if firmware can stream all pressure channels
- [ ] Design marker placement (talk to Wei about occulsion)
- [ ] Test sync latency between cameras and pressure log
- [ ] Budget for USB camera and markers
