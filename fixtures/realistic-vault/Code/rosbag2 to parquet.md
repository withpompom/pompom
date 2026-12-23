---
id: 8hrypph9v0
---

## Why parquet

Training on rosbag2 directly is slow. Converting to parquet means we can memory-map the data, do quick filtering (e.g., just images and joint states), and load batches efficiently during training. Also makes it easier to share cleaned datasets without passing around massive bag files. Parquet also handles nested schemas reasonably well for our multi-modal data.

## Reading bags

The script needs to handle rosbag2 SQLite backend (not the old rosbag1 format). Key topics we care about:
- `/arm/joint_states` - joint positions, velocities
- `/camera/color/image_raw` - RGB images
- `/gripper/command` - action labels from [[Teleop data collection]]
- `/tf` for end-effector pose

```python
from rosbag2_py import SequentialReader
import sqlite3

reader = SequentialReader()
reader.open(bag_path)

schema = reader.get_all_topics_and_types()
for topic_type in schema:
    print(f"{topic_type.name}: {topic_type.type}")
```

The schema comes from `metadata.yaml`. Deserialise messages using the type info, then flatten into numpy arrays or pandas DataFrames. Camera images go into separate files (too large for the main table); store the path in the parquet.

## Timestamp alignment

This is where things get tricky. Rosbag timestamps can drift across sensors, and [[the off-by-one frame]] still haunts me. Decision: use `/arm/joint_states` as the reference clock (most reliable, highest frequency at 100 Hz). For each joint_states message, find the nearest camera frame within ±10 ms. If no frame exists in that window, skip the timestep.

Log misalignments to a separate table so we can audit them later. Sam suggested also storing the raw ROS timestamps as a separate column so we can re-align later if needed (he's right, learnt that the hard way).

For gripper commands, they're lower frequency. Match each command to the nearest joint state, then associate both to the same image frame. This is less precise but good enough for learning. #code/python #code/tools
