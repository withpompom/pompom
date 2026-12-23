---
id: r52qkfx8wz
tags:
  - project/gripper
  - hardware
status: in progress
version: v3
---

# ROS node for gripper

The gripper needs a clean ROS 2 interface between the microcontroller (which runs the [[Control loop]]) and the world model. Right now the valve driver is just Arduino code; we need a node that wraps the pressure commands and sensor readings so the learned model can call open, close, set_pressure without knowing about serial protocols or timing.

## Interfaces

The node should expose three main actions:
- `open`: fully open the gripper (set target pressure to 0)
- `close`: fully close the gripper (set target pressure to max)
- `set_pressure`: set target pressure for each finger independently (float between 0.0 and 1.0, normalized)

These come from [[World model 接口]], which expects a command rate of about 20 Hz with action space as target pressure. The node runs at 200 Hz on the microcontroller (see [[Control loop]]), so we have room for latency.

The node also publishes sensor state continuously: current pressure on each finger, gripper position (from the IMU or soft sensor if we add one), and any fault flags. Image stream comes from a separate camera node; the gripper just publishes its own state.

## Topics and services

Main ROS 2 interface:

- `/gripper/set_pressure` (service or action): takes target pressures. Going with an action for now because we want feedback on whether the target is being reached, and it's safer than a fire-and-forget service.
- `/gripper/sensor_state` (publisher): publishes at 200 Hz. Message has `[pressure_finger_0, pressure_finger_1]`, `position`, `timestamp`, `fault_flags`.
- `/gripper/pressure_cmd` (internal, debug only): what the node actually sends to the microcontroller each control cycle. Helps debugging when tuning [[Control loop]].

The node subscribes to `/gripper/enable` to arm/disarm the gripper. Safety first: if we don't get a heartbeat on that topic for more than 500 ms, go to safe state (depressurize).

Serial communication to the microcontroller is at 115200 baud. [[Valve driver code]] handles the solenoids and there's a known bug where the valve stays open on reset, so the node has to send a "clear fault" message on startup.

## Code skeleton

Structure in Python using `rclpy`:

```python
class GripperNode(Node):
    def __init__(self):
        super().__init__('gripper')
        self.serial_port = serial.Serial('/dev/ttyUSB0', 115200, timeout=0.05)
        
        # Actions
        self._action_server = ActionServer(
            self,
            SetPressure,
            'set_pressure',
            self.execute_set_pressure_callback
        )
        
        # Publishers
        self.sensor_pub = self.create_publisher(GripperState, 'sensor_state', 10)
        self.debug_pub = self.create_publisher(Int32MultiArray, 'pressure_cmd', 10)
        
        # Subscribers
        self.enable_sub = self.create_subscription(Bool, 'enable', self.enable_callback, 10)
        self.last_enable_time = self.get_clock().now()
        
        # Timer for read loop at 200 Hz
        self.create_timer(0.005, self.read_sensors)
        
        # Clear fault on startup (valve driver bug)
        self.send_command('CLEAR_FAULT')
        self.enabled = False
        
    def read_sensors(self):
        # Read from serial, parse pressure values
        # Publish to sensor_state topic
        
    def execute_set_pressure_callback(self, goal):
        # Set target pressures, wait for convergence or timeout
        # Send feedback to action client
        
    def enable_callback(self, msg):
        self.last_enable_time = self.get_clock().now()
        self.enabled = msg.data
        if not self.enabled:
            self.send_command('DEPRESSURIZE')
```

The node is stateless except for caching the last command sent. Commands to the microcontroller are simple: `SET_PRESSURE 0.7 0.5` for finger 0 at 70%, finger 1 at 50%. The microcontroller echoes back the actual pressure every 5 ms.

- [x] Serial protocol working with Arduino
- [ ] ROS 2 node skeleton
- [ ] Test with simulation before hardware

## Timing issues

The microcontroller loop is 200 Hz, but the world model only sends commands at 20 Hz. We're fine there. However, there's latency to consider: serial communication adds 5-10 ms, and the gripper needs maybe 200-500 ms to reach target pressure depending on the setpoint. [[World model 接口]] worries about this.

The action server should have a generous timeout (maybe 2 seconds) because soft grippers are slow. For the action goal, we'll accept "close enough" - if pressure is within 5% of target for 100 ms, consider it reached.

Heartbeat check: if enable topic goes silent, we have a 500 ms grace period before depressurizing. This prevents a ROS crash from leaving the gripper pressurized.

The sensor_state message needs accurate timestamps (use `self.get_clock().now()`) so the world model can align observations with actions, especially when combining with the camera stream.

## To do

- [ ] Finish serial protocol parser (handle partial messages)
- [ ] Test CLEAR_FAULT command on real hardware
- [ ] Write launch file using [[ROS 2 launch files]] pattern for two-arm setup
- [ ] Decide: should we publish raw ADC values or already-calibrated pressure? I think calibrated, less work for the model.
- [ ] Add diagnostics aggregator for pressure sensor health
- [ ] Talk to Priya about expected pressure range - what's the normalized 0.0-1.0 scale actually in kPa?
- [ ] Test with Tom's manipulation experiments once the closed loop is stable
