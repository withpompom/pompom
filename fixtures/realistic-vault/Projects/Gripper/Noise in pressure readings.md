---
id: 79326y33kq
---

# Noise in pressure readings

## Symptoms

The MPX5100 pressure sensor output jitters by about 2 kPa when the pump is running. Makes it impossible to get stable readings for gripper force control. The noise is clearly correlated with pump cycles - spikes every time the diaphragm fires. Already chose this sensor over alternatives (see [[Pressure sensor choice]]), so need to fix the noise rather than swap hardware.

## Things tried

Added a 100 nF ceramic capacitor directly across the sensor supply pins - helped slightly but not enough. Then implemented a simple low-pass filter in software: moving average over the last 5 samples at 100 Hz. That dampens the jitter to about 0.5-1 kPa, which is acceptable for force feedback, but introduces ~50 ms lag that's noticeable when closing the gripper.

Checked the wiring carefully (see [[Sensor 接线#Pinout]]) - 5V supply with 分压 to 3.3V for the ADC input. Supply lines are reasonably clean on the bench, so the noise is likely coupling through the pump itself rather than PSU ripple. The pump is a real culprit here (see [[Pump noise]]) - diaphragm pumps are inherently noisy electrically and mechanically.

Tried shielding the sensor cable with a twisted pair and ran it separately from pump power. Marginal improvement maybe.

## Current fix

Going with the software filter for now - 5-sample moving average gives acceptable noise rejection without making the gripper feel sluggish. The 50 ms lag is fine for our manipulation tasks; we're not doing fast force servoing. If we need faster response later, will need to either:
- Add a small pressure reservoir to damp pump oscillations (see [[Pump noise]])
- Switch to a quieter pump (expensive)
- Better grounding/shielding in the enclosure

For now this works. Document the filter cutoff frequency (approx 10 Hz) and note that real sensor bandwidth is limited by the software, not the hardware.

#project/gripper #hardware
