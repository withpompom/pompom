---
status: active
version: v3
---

# Control loop

## Plant model

The soft gripper fingers are driven by pneumatic pressure. Each finger has a silicone chamber connected to a regulator that reduces main line pressure (nominally 5 bar from the pump) down to 0-2.5 bar at the finger. The dynamics are relatively slow compared to a rigid gripper - pressure builds over ~200-300 ms and settling time is another 100-200 ms depending on the load. The relationship between applied valve command and finger force is not linear, but we can approximate it locally as first-order:

$$\frac{dP}{dt} = k(u - P)$$

where $P$ is finger pressure, $u$ is the normalized valve input (0 to 1), and $k$ is the time constant. This is loose but good enough for tuning. Real characterization will come from stepping the valve and logging pressure with the load cell, which I need to do properly once the sensor calibration is solid.

The two main sources of noise in the pressure signal are electrical noise from the solenoid switching and [[Pump noise]], which is annoying and we probably need to address.

## Bang-bang

Starting with bang-bang control because it's simple, works well for pneumatics, and gives us a baseline. The logic is: if measured pressure $P$ falls more than $\delta$ below target $P_{ref}$, open the valve fully. If it exceeds $P_{ref} + \delta$, close it. Hysteresis $\delta$ prevents chatter.

- [x] Tune hysteresis on real hardware
- [ ] Test with a range of target pressures and loads
- [ ] Log response curves for system ID

The bang-bang approach should get us to within ±0.1 bar of setpoint, which is probably acceptable for many tasks. But for fine manipulation - especially when the world model is learning delicate pressure profiles - we'll eventually want something smoother.

## PI controller

Switching to PI with anti-windup because the model learns target pressures continuously across the 0-2.5 bar range, and bang-bang will oscillate too much. The controller is:

$$u = K_p e + K_i \int e \, dt + u_{ff}$$

where $e = P_{ref} - P$ is the error. Anti-windup: if the valve saturates (can't go more negative than fully closed or more positive than fully open), we stop integrating. Standard trick is to track the error between the saturated and unsaturated outputs and feed that back into the integrator:

$$\dot{I} = K_i e - K_d (u - u_{sat})$$

Gains $K_p$ and $K_i$ will depend on the loop rate and the plant time constant. I'll tune them empirically once we have the microcontroller reading the pressure sensor reliably.

The interface from the learned world model is [[World model 接口]]: we receive a target pressure command (0-2.5 bar per finger) at 20 Hz, and our local 200 Hz controller tracks that setpoint.

## Code sketch

The control loop runs on an STM32H7 microcontroller at 200 Hz (5 ms ticks). Pressure is read via I2C from an MPRLS sensor. The valve commands go out as PWM to the [[Valve driver code]].

```c
// Simplified pseudocode
volatile float pressure = 0.0;
volatile float target = 0.0;
volatile float integral = 0.0;

void control_isr(void) {
    // Read pressure
    pressure = read_mprls_i2c();
    
    // Compute error
    float error = target - pressure;
    
    // PI with anti-windup
    float output = Kp * error + Ki * integral;
    
    // Saturate
    float saturated = fmax(-1.0, fmin(1.0, output));
    
    // Anti-windup feedback
    integral += error - Kd * (output - saturated);
    
    // Drive valves via PWM
    set_valve_pwm(saturated);
}

void receive_target(float new_target) {
    target = fmax(0.0, fmin(2.5, new_target));
}
```

The world model sends target updates over USB serial at 20 Hz. We validate the message, update the setpoint, and the ISR does the rest.

## Timing

200 Hz is fast enough to handle the pneumatic time constants without lag, but there's still [[Control loop latency]] to worry about. The command from the world model arrives every 50 ms (20 Hz), and there's a 140 ms round-trip delay end-to-end on the real arm, which probably explains some of the oscillation we saw in early tests.

- [x] Log timestamps from world model → command → valve → sensor
- [ ] Measure actual latency on the test rig
- [ ] See if we can reduce it with USB interrupt instead of polling

The microcontroller timer is synchronized to the sensor I2C clock, so there's no race condition there. Valve commands are updated every 5 ms.

## Next

- [ ] Finish the antiwindup code and test on the bench
- [ ] Run step response tests at different pressures
- [ ] Measure the steady-state error under load
- [ ] Integrate with the world model receiver code
- [ ] Document the tuning procedure for $K_p$ and $K_i$

#project/gripper #hardware
