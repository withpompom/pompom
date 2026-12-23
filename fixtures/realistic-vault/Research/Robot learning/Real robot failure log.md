---
id: 60x1wdtgzk
tags:
  - research/robot-learning
  - research/sim2real
---

# Real robot failure log

## Log

| Date | Task | Failure type | Notes |
|------|------|--------------|-------|
| 2025-01-08 | YCB cup | Depth noise | Gripper closed on table edge, 2cm offset. Sunny window glare. |
| 2025-01-09 | Sichuan pepper jar | Missed grasp | Suction pad failed, object slipped during lift. Repeated 3x, all failed. |
| 2025-01-12 | Cable snag (1) | Hardware | Finger caught on umbilical near shoulder joint. Gripper jammed mid-approach. Took 10min to untangle. |
| 2025-01-14 | Foam brick | Depth noise | Noisy depth at grasp contact point, misjudged surface normal by ~15°. Unstable pinch. |
| 2025-01-16 | Wood block | Depth noise | Similar issue - depth spikes near edges. Policy overconfident, went for weak grasp. |
| 2025-01-18 | Cable snag (2) | Hardware | Umbilical wrapped around wrist during retraction. Caught during swing to bin. |
| 2025-01-21 | Plastic bowl | Depth noise | Reflective rim caused saturation. Gripper depth prediction way off. |
| 2025-01-25 | Mug | Depth noise | Partial occlusion from my hand during reset. Policy didn't recover well. |

## Patterns

Depth noise is the main culprit - 6 out of 8 failures trace back to noisy or ambiguous depth readings near grasp contact. This aligns with what [[Sim-to-real gap]] shows: sim depth is clean, real Realsense is not. The two cable incidents are separate: both happen during high-speed motion (approach or retraction), gripper frame collides with umbilical routing. Not a grasp failure, but takes the whole arm offline.

Most depth noise failures happen on reflective or thin-edged objects (rim grasp fails). Sunny days make it worse. Depth prediction in the policy trained on sim data doesn't generalise to these edge cases.

## To fix

- Add depth augmentation to training: synthetic noise, occlusion, saturation patterns. Need to retrain policy or fine-tune on real data.
- Immediate: move Realsense further back, angle down to reduce glare and rim reflections. Test this week.
- Cable routing: reroute umbilical away from shoulder swing path. Ask Marta to help with clipping.
- For next formal eval, need to include high-reflectance objects in the [[Eval protocol]] grid.
- Consider filtering or confidence thresholding on depth before grasp execution. Even a simple bilateral filter might help.
