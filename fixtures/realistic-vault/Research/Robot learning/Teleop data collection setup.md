---
tags:
  - research/robot-learning
---

# Teleop data collection setup

## Hardware

Got the Spacemouse mounted on the left of the operator station. Right now using Logitech gripper button, but need to test whether we can get the foot pedal working again - Sam joked about this being as involved as learning Mandarin tones.

Camera setup: three Intel RealSense D435i units. Two mounted on fixed arms pointing at the table from ~45 degrees (left and right), one on the gripper itself with a bracket Tom designed. All tethered to the collection PC via USB3, which means limited cable run. The gripper cam can rotate; need to dial in the angle per task.

The arm itself is the UR5e in collision mode, which Okafor insisted on. Slower pickup but much safer when operators get tired. We tried the faster mode in week one and had a near-miss with Tom's hand.

Checklist before session:
- [x] Mount all three cameras
- [x] Check USB power delivery to hub
- [x] Verify the gripper's battery is above 80%
- [x] Zero the arm at start position
- [ ] Test audio sync (keep forgetting this)

## Camera calibration

All three cameras need intrinsics measured at the start of the week. I've got the checkerboard in the cupboard. The gripper camera especially drifts if we don't recalibrate after moving the bracket.

For now, extrinsics are rough - measured with a ruler and cross-checked visually. Proper calibration would need a calibration rig, which Okafor said is "future work" (read: not in the budget). When I convert to HDF5 via [[Dataset format conversion#Conversion script]], I'll embed the intrinsics in metadata but leave extrinsics as TBD. This will annoy downstream users but at least it's documented.

Timestamp sync: this is the killer. RealSense cameras have their own clocks and USB introduces jitter. We're syncing via software trigger on the collection PC, and it works to within ~10ms across the three streams. The conversion script handles this, though there was a timestamp alignment bug last month that took a day to track down.

## Operator protocol

After [[Wei data collection day]], where half the episodes had wildly inconsistent gripper heights, I wrote out explicit operator rules. Post these in the lab:

| Task | Start config | Grasp height | Release height | Notes |
|------|--------------|--------------|-----------------|-------|
| Scoop | Cup at origin | 8cm above bin | Return to cup | Keep wrist level |
| Stack | Block A on table | 6cm above B | 2cm above B | No rotation |
| Insert | Peg at (0,0,0) | 7cm above hole | 4cm above board | Slow descent |

Operators must:
- Do 1-2 practice runs before collecting data
- Call out "starting" and "done" - helps with logging
- If the gripper drops the object, restart the episode
- Watch the display the whole time; no multitasking
- Take a 10-minute break every 15 demos

We're going with [[Spacemouse vs VR teleop]] - VR after a week of testing, even though it's tiring. The Spacemouse is steadier but too slow for these tasks; VR gives the speed we need. With filtering on the controller input, jitter near contact is manageable. I'll have an operator do max 15 demos before switching.

Target is 50 demos per task per operator session. [[Teleop data collection]] had this agreed with Marta, and it's realistic without burning people out completely. Some days we'll hit 40 if the arm faults or someone's hand cramps.

## Storage and naming

Raw video goes to /lab/teleop_raw/{task}/{operator_id}/{date}/. Each episode is named:

`{task}_{date}_{operator_id}_{episode_num}.bag`

e.g. `scoop_2024_01_16_qiao_08.bag`

The .bag format is ROS standard; stores all three camera feeds plus gripper state, joint positions, and timestamps. Later I run [[Dataset format conversion#Conversion script]] to convert to HDF5 with the naming:

`{task}_{date}_{operator_id}_{episode_num}.h5`

Metadata inside includes intrinsics, rough extrinsics, task description, and operator notes (if any). Index file tracks which episodes are usable (some get corrupted or have weird sensor glitches).

Keep a log sheet next to the arm. Write down: operator name, task, episode count, any failures or notes. Marta wants this for tracking.

## Things that went wrong

The gripper camera fell off its bracket in week one. Tom's bracket design was fine but I didn't tighten the collar properly. Lost an afternoon of data and the bracket needed adjustment. Now I double-check before every session.

USB hub reset issue: if we hot-plug a camera, the whole hub sometimes drops. Have to reboot the collection PC. Solution: don't hot-plug. Pre-mount everything.

One operator (not naming names) kept the gripper at inconsistent heights and we didn't catch it until conversion. Now we check the first 3 episodes visually before proceeding.

The timestamp sync worked fine until we moved the lab PC closer to the WiFi router. EMI started causing missed frames on one camera. Moved the cables away from power lines and it settled. Lesson: cable routing matters.

Audio sync - we keep forgetting to check this. The lavalier mic on the operator is supposed to record, and we want it synced to video for post-hoc analysis. Still not working reliably. Low priority but annoying.
