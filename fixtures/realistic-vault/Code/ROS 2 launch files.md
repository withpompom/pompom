---
id: x4vv1n4p3t
tags:
  - code
  - code/tools
---

# ROS 2 launch files

## Skeleton

Basic Python launch file structure for two-arm setup. Much cleaner than XML.

```python
from launch import LaunchDescription
from launch_ros.actions import Node
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration

def generate_launch_description():
    arm_ns = LaunchConfiguration('arm_ns')
    
    declare_arm_ns = DeclareLaunchArgument(
        'arm_ns',
        default_value='arm_left'
    )
    
    return LaunchDescription([
        declare_arm_ns,
        Node(
            package='arm_control',
            executable='controller',
            namespace=arm_ns,
            parameters=[...],
            remappings=[...]
        )
    ])
```

Run with `ros2 launch my_pkg launcher.py arm_ns:=arm_right`.

## Params and remaps

Load params from YAML file:

```python
from ament_index_python.packages import get_package_share_directory
import os

config_dir = get_package_share_directory('my_pkg')
params_file = os.path.join(config_dir, 'config', 'params.yaml')
```

Then pass `parameters=[params_file]` to Node. YAML structure mirrors namespacing.

Remappings handle topic name conflicts. For the dual-arm rig:

```python
remappings=[
    ('gripper_cmd', [LaunchConfiguration('arm_ns'), '/gripper_cmd']),
    ('joint_states', 'state')
]
```

Check [[ROS 2 QoS mismatch]] if topics vanish; usually best_effort vs reliable subscriber mismatch. Also applies when loading bag data with [[rosbag2 to parquet]].

## Namespaces

Always namespace the arms separately. Avoids collisions between left and right controllers.

```python
Node(
    package='arm_driver',
    executable='driver',
    namespace=['arm', arm_ns],  # arm/arm_left or arm/arm_right
)
```

Nested namespaces stack nicely. Parameters in YAML should mirror: `arm.arm_left.max_velocity` etc.

Honestly prefer Python launch files. XML is verbose and harder to debug. With Python you get conditionals, loops, and actual logic. Only downside: have to remember LaunchConfiguration() for dynamic args, not string substitution.
