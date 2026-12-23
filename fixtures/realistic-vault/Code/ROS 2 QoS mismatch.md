---
id: vh506yw115
---

# ROS 2 QoS mismatch

## Symptom

Spent two hours yesterday tracking down why Tom's camera driver node was publishing but our gripper control subscriber wasn't receiving anything. The node looked fine - no errors, rostopic list showed `/camera/image_raw` there. But `ros2 topic echo /camera/image_raw` printed nothing. Dead silent.

Tried restarting everything. Checked if the camera was actually connected (it was). Looked at CPU usage (normal). Then I realized: the publisher and subscriber were probably using different QoS policies. Classic ROS 2 gotcha that catches everyone at least once.

## Diagnosis

Ran `ros2 topic info -v /camera/image_raw` and there it was:

```
Publisher count: 1
  Node name: /camera_driver
  Node namespace: /
  Topic type: sensor_msgs/msg/Image
  Reliability: BEST_EFFORT
  Durability: VOLATILE
  History: KEEP_LAST, depth: 5
  Lifespan: Infinite
  Deadline: Infinite
  Lifespan: Infinite
  Liveliness: AUTOMATIC
  Liveliness lease duration: Infinite

Subscription count: 1
  Node name: /gripper_control
  Node namespace: /
  Topic type: sensor_msgs/msg/Image
  Reliability: RELIABLE
  Durability: VOLATILE
  ...
```

There. BEST_EFFORT vs RELIABLE. The camera driver was using the sensor_msgs default (best effort, makes sense for video), but the gripper control node was trying to subscribe with RELIABLE. ROS 2 won't connect them - the QoS has to match on reliability. Sam keeps comparing this to network protocols and honestly he's right; you can't have one side saying "I promise delivery" and the other saying "I'll try my best, no promises".

## QoS profiles table

| Profile | Reliability | Durability | History | Use case |
|---------|-------------|-----------|---------|----------|
| SENSOR_DATA | BEST_EFFORT | VOLATILE | KEEP_LAST (depth: 5) | Camera, lidar, IMU feeds |
| SERVICES_DEFAULT | RELIABLE | VOLATILE | KEEP_LAST (depth: 5) | Service calls, RPC-like |
| PARAMETERS_DEFAULT | RELIABLE | VOLATILE | KEEP_LAST (depth: 5) | Parameter server |
| DEFAULT | RELIABLE | VOLATILE | KEEP_LAST (depth: 10) | General topics, commands |
| SYSTEM_DEFAULT | RELIABLE | TRANSIENT_LOCAL | KEEP_LAST (depth: 5) | Critical data that must persist |

The issue: camera_driver was using SENSOR_DATA (best_effort), gripper_control was explicitly setting RELIABLE somewhere in its subscription setup. Need to match them.

## Fix in the node

Found the problem in `gripper_control.cpp`. Tom had set:

```cpp
auto qos = rclcpp::QoSInitialization::from_rmw_qos_profile(
    rmw_qos_profile_reliable_qos);
auto sub_options = rclcpp::SubscriptionOptions();
sub_options.qos_overriding_options = rclcpp::QosOverridingOptions::with_default_policies();

this->image_subscription_ = this->create_subscription<sensor_msgs::msg::Image>(
    "/camera/image_raw",
    qos,
    std::bind(&GripperControl::image_callback, this, std::placeholders::_1),
    sub_options);
```

He'd used `rmw_qos_profile_reliable_qos` for a sensor feed. Wrong choice. Changed it to:

```cpp
auto qos = rclcpp::QoSInitialization::from_rmw_qos_profile(
    rmw_qos_profile_sensor_data);
```

Or better, use the C++ helper:

```cpp
this->image_subscription_ = this->create_subscription<sensor_msgs::msg::Image>(
    "/camera/image_raw",
    rclcpp::SensorDataQoS(),
    std::bind(&GripperControl::image_callback, this, std::placeholders::_1));
```

Much cleaner. Now it connects.

- [x] Fix gripper_control.cpp QoS profile
- [x] Test with `ros2 topic echo`
- [ ] Document this in team wiki (keep forgetting)
- [ ] Check other subscribers in the codebase for similar issues

Related to this: when we move to processing rosbag2 recordings, we'll need to be careful about QoS there too. See [[rosbag2 to parquet]] for the conversion pipeline. Also had QoS weirdness with the [[gripper serial bug]] fix, though that was a different layer entirely.

#code/tools

## Left to do

- Audit all subscriber creation across arm and gripper nodes. Tom tends to copy-paste and not think about QoS.
- Add a pre-flight checklist: run `ros2 topic info -v` on all major topics before running experiments.
- Maybe write a small launch file validator that checks QoS compatibility? Probably overkill, but would catch this instantly.
- Talk to Dr Okafor about adding QoS policy documentation to the lab wiki. Too many people (including me) learn this the hard way.
