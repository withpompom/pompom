---
tags:
  - project/gripper
  - hardware
status: active
---

# World model 接口

## Action space

The world model outputs target pressure commands for each finger, and we feed these directly to the low-level [[Control loop]]. Right now settling on 5 fingers (or 3 fingers + 2 palm actuators, still deciding), so action vector is:

$$\mathbf{a}_t = [p_1, p_2, p_3, p_4, p_5]$$

where each $p_i \in [0, 100]$ kPa. 100 kPa是最大安全压力，超过这个 the silicone starts tearing. Actually asked 小雨 about the material properties last week and she said deformation becomes nonlinear above 80 kPa anyway, so 让 world model 训练的时候学到了个 implicit saturation. 

Command rate is 20 Hz from the world model. That's slow enough to not kill the microcontroller but fast enough that we can react to slipping if the vision detects it. The [[Control loop]] runs at 200 Hz internally, doing pressure feedback control, so it smooths out any jitter from the 20 Hz commands.

One thing I keep worrying about: do we want to discretize the pressure or keep it continuous? Continuous is more natural for the world model (它的 output layer is just a linear projection), but maybe quantizing to 5 kPa steps would force it to learn more robust policies. 让我 run an ablation on this once we have enough data.

## 观测

Observation includes:
- Pressure readings from all 5 fingers, sampled at 20 Hz (synced with action commands)
- Wrist-mounted RGB camera, 640x480, also nominally 20 Hz
- Joint positions and velocities from the robot (7-DOF arm)

![[Attachments/gripper-v2-sketch.png]]

The pressure sensors are MPX5100, giving us 0-100 kPa with ~2% accuracy. 之前考虑了 cheap analogue sensors but the noise would kill the learning. Joint state is essentially free (arm已经发给我们了), but the 相机 is the real bottleneck.

压力数据很干净，但 Camera latency 是个问题. The wrist camera lags by about 80 ms, which means 当 world model 看到 gripper closing 的时候，actual pressure might already have spiked. We'll need to either:
1. Shift frames backward in the dataset during preprocessing (a bit annoying, how many frames exactly?)
2. Give the world model an explicit history, like the last 4 frames, so it can learn the timing

I think option 2 is cleaner. Stack the last 4 frames (80 ms of history at 20 Hz) and let it figure out the dynamics itself. The model can learn that "this image was taken 80 ms ago relative to the pressure I'm seeing now."

## Latency

Total end-to-end latency from observation to action:
- Camera capture + USB transfer: ~50 ms
- World model inference (CPU, Torch): ~30 ms if we're careful, could be 60 ms if I'm lazy
- Network roundtrip to the microcontroller: ~10 ms
- Control loop settling: handled by [[Control loop]] at 200 Hz, so ~5 ms on average

Total: ~100 ms in the fast path, 150 ms if the inference is slow. That's probably acceptable for manipulation, we're not doing fast flicking motions, mostly slow grasping and reorienting.

But here's the thing: 如果 world model 没有看到 pressure feedback (because of the 80 ms lag), it might command pressures that are actually way too high, and then the low-level controller has to emergency-stop. The [[Control loop]] has built-in safety limits (anti-windup, I think?), so it won't go haywire. Still, it's ugly. 

Need to decide: do we want the world model to run at 20 Hz or can we push it to 30 Hz? 30 Hz might give us fresher observations and closer to reactive control. But then we burn more compute and the microcontroller might struggle with PWM timing for the solenoid valves.

## Safety limits

Hard limits on the hardware side:
1. Max pressure 100 kPa (material limit)
2. Max rate of change: no more than 20 kPa per command cycle. So if we go from 0 to 100 kPa, it takes at least 5 cycles = 250 ms. This is enforced in the low-level [[Control loop]].
3. Emergency stop on any sensor reading > 110 kPa (sensor glitch detection)
4. Valve duty cycle: no more than 95% to avoid overheating the solenoid

On the learning side, we should probably constrain the action space during training, maybe clip to [0, 90] kPa and let the robot learn that softer grasps are safer. But I'll push back on that, the model should learn the physics and make its own decisions.

也想过 add a penalty term to the reward for high pressure, but that's entangled with task performance. If we're supposed to lift a heavy object, we need high pressure. Let the task define the constraints.

## Open questions

- Deformation state: Should we give the world model an explicit measurement of how much the fingers have deformed? Right now it has to infer this from images, which is slow. If we measure it (maybe using a second camera, or strain sensors on the fingers?), we could give it as a latent state input. But that adds hardware complexity.

- How much does the sensor lag matter? The MPX5100 has a ~5 ms response time, which is OK, but the USB polling might introduce another 10-20 ms. Should we log timestamps and account for this in the dataset?

- Do we need 5 fingers? The gripper is more stable with 5 but harder to control. Could do 3 fingers + passive compliant base. Simpler world model, but less dextrous.

| Finger config | Stability | Control complexity | Dexterity |
|---|---|---|---|
| 3 finger | medium | low | low |
| 5 finger | high | high | high |
| 4 finger + base | medium-high | medium | medium |

- Pressure feedback是否 sufficient for learning? Or do we need proprioceptive sensors on the wrist (force/torque sensor)? 其实 if the arm senses it's slipping (via joint torque) that's another signal. But that couples the gripper learning to the whole-arm dynamics. Not sure if it's worth it.

- Action smoothing: should the world model output smooth pressure trajectories (like polynomial splines) instead of discrete setpoints? That would reduce jarring, but it's more complex. Keep it simple for now.

See also: [[Pressure sensor choice]], [[Valve driver code|valve driver code]], [[Gripper deformation as latent state]], [[Camera latency]]
