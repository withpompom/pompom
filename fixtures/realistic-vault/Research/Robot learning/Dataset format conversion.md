---
id: wr7yyt5bbe
tags:
  - research/robot-learning
---

## Raw format

Raw teleop recordings come out of the system as separate streams: RGB video from two cameras (h264, ~30fps), joint state CSV with encoder readings and command voltages, gripper state events (JSON lines). Timestamps are milliseconds since epoch, but they're recorded on different machines so there's always drift.

Following [[Teleop data collection setup]], we've been consistent about directory structure and naming since last month. Each episode is in its own folder with `video_left.mp4`, `video_right.mp4`, `joints.csv`, `gripper_events.jsonl`.

## Conversion script

The conversion writes everything into a single HDF5 file per episode. This makes it much faster to load during training and keeps related data together. Schema:
- `/observations/images_left` and `/observations/images_right`: decoded frames, uint8
- `/observations/state`: joint angles (6DOF) and gripper position (continuous 0-1)
- `/actions`: target joint velocities from operator
- `/metadata`: task name, operator, duration, camera calibration

```python
def episode_to_hdf5(episode_dir, output_path):
    with h5py.File(output_path, 'w') as f:
        timestamps = align_timestamps(
            load_csv(episode_dir + '/joints.csv'),
            load_video_frames(episode_dir + '/video_left.mp4'),
            load_jsonl(episode_dir + '/gripper_events.jsonl')
        )
        # resample to 30hz, forward-fill gripper state
        # save arrays...
```

## Bugs

Timestamp alignment is still brittle. The camera and joint PC clocks drift by 200-400ms over a 5-minute demo. I've been using the first frame of video as the anchor and linear interpolation on the joint CSV, which works ok but occasionally causes frame skips if a camera stalls.

Tom noticed that `gripper_events.jsonl` timestamps are sometimes off by whole seconds - probably the event logger init time. Need to check whether it's a display/recording clock issue or something in our logging setup. Will ask Wei about the firmware version on the gripper controller.

Also: some early episodes (before Marta updated the naming scheme) have inconsistent frame counts in left/right video pairs. The script should probably validate this and throw an error rather than silently truncating.
