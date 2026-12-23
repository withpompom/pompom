---
tags:
  - code
  - code/python
---

# pressure sensor calibration

## Setup

Three pressure sensors on the soft gripper: proximal, middle, distal. Using SMC PSE560 transducers, 0-1 MPa range, 4-20 mA output. Conditioned through a Teensy 4.1 with 16-bit ADC, running at 100 Hz sampling. Data logged over serial at 115200 baud (note: had [[gripper serial bug]] where partial reads were corrupting frames - fixed with framing bytes and length prefix).

Calibration rig: Enerpac pneumatic pump + Hydac reference gauge (Hydac WSM 05, certified ±0.5% FS). Tubing connected to each sensor in parallel with reference. Room temperature roughly 20-22°C during this run. I should have logged temperature more carefully - that's a regret.

Applied pressures in steps from 0 (atmospheric) to 1 MPa, holding for ~30 seconds at each point to let readings settle. Recorded 10 reference points per sensor. Raw ADC values converted to voltage then to pressure via datasheet: $P = \frac{V - 0.5}{3.5}$ MPa (nominal transfer function).

## Fit

First tried linear calibration of the form $P_{\text{true}} = a \cdot P_{\text{raw}} + b$. Least squares fit gives reasonable $R^2 > 0.98$ for all three sensors, but residuals are not random - there's structure. Tried adding a quadratic term:

$$P_{\text{true}} = a_0 + a_1 P_{\text{raw}} + a_2 P_{\text{raw}}^2$$

This is better. Distal sensor especially benefits: quadratic coefficient $a_2 \approx -0.015$ MPa$^{-1}$. The nonlinearity is small but real. Possibly hysteresis in the transducer itself, or the ADC is misbehaving at certain ranges. Need to check the conditioning circuit.

Saving fits as Python pickle for the gripper controller. Tom mentioned we should also record uncertainty per sensor in [[rosbag2 to parquet]] pipeline - mark each measurement with its residual std dev so downstream training doesn't weight bad sensors equally.

| Sensor  | Linear $R^2$ | Quad $R^2$ | $a_0$ (MPa) | $a_1$  | $a_2$ (MPa$^{-1}$) |
|---------|--------------|------------|------------|--------|------------------|
| Proximal | 0.987 | 0.992 | -0.008 | 1.043 | -0.012 |
| Middle | 0.989 | 0.991 | 0.002 | 1.036 | -0.009 |
| Distal | 0.983 | 0.995 | 0.015 | 1.051 | -0.015 |

## Readings

Raw table of reference vs sensor readings (first run, 21 Sept, ~20.5°C):

| Ref (MPa) | Prox Raw | Mid Raw | Dist Raw | Prox Err % | Mid Err % | Dist Err % |
|-----------|----------|---------|----------|-----------|-----------|-----------|
| 0.00 | 0.001 | -0.003 | 0.005 | - | - | - |
| 0.10 | 0.099 | 0.098 | 0.104 | -1.0 | -2.0 | +4.0 |
| 0.25 | 0.247 | 0.251 | 0.268 | -1.2 | +0.4 | +7.2 |
| 0.50 | 0.512 | 0.495 | 0.531 | +2.4 | -1.0 | +6.2 |
| 0.75 | 0.761 | 0.744 | 0.814 | +1.5 | -0.8 | +8.5 |
| 1.00 | 1.008 | 0.991 | 1.087 | +0.8 | -0.9 | +8.7 |

Distal sensor is consistently high and nonlinear. Could be a connector issue or the transducer is out of spec. Will replace and re-do this. Quadratic fit brings max error down to ~1.5% which is acceptable, but I'd prefer better.

Code for the fit (Python):

```python
import numpy as np
from scipy.optimize import curve_fit

def quadratic(x, a0, a1, a2):
    return a0 + a1 * x + a2 * x**2

# sensor data
p_true = np.array([0.0, 0.1, 0.25, 0.5, 0.75, 1.0])
p_raw_dist = np.array([0.005, 0.104, 0.268, 0.531, 0.814, 1.087])

popt, _ = curve_fit(quadratic, p_raw_dist, p_true)
a0, a1, a2 = popt
print(f"a0={a0:.4f}, a1={a1:.4f}, a2={a2:.4f}")
```

## Drift

Here's the worry: I did a second calibration run on 24 Sept at ~18°C, and the offsets had shifted. Proximal drift ~0.02 MPa across the range, middle ~0.015 MPa. This could be temperature drift in the transducers themselves (they spec'd ±0.05%/°C) or in the conditioning circuit. Over a 4°C drop I'd expect maybe 0.002 MPa drift, not 0.02.

Possibility 1: The reference gauge was not warmed up properly on the first run. I should zero it fresh each time.

Possibility 2: The ADC reference voltage on the Teensy drifted. It's running on the 3.3V from USB, which varies if the laptop is on battery vs wall power.

Possibility 3: Actual transducer aging or a connector getting loose - less likely after 3 days.

Need to log ambient temperature during the next calibration and see if there's a correlation. Also switching to a dedicated 3.3V reference for the ADC input. See [[sensor drift log]].

## To do

- [ ] Replace distal transducer (order SMC PSE560 spare)
- [x] Code the quadratic calibration into gripper firmware
- [ ] Set up temperature logging (DHT22 on spare Teensy pin)
- [x] Document the fits in the lab notebook (paper copy, too)
- [ ] Run calibration again after temperature stabilisation - maybe do it first thing Monday morning when lab has been idle all night
- [ ] Check that [[the off-by-one frame]] type errors aren't happening with pressure timestamps in the rosbag pipeline
- [ ] Review [[Calibration todo]] before next session
- [ ] Compare against [[传感器标定]] notes - Marta did a calibration in May, check if her method is better

Sam wants me home by 7 for dinner. I'll finish the replacement order tomorrow and cycle home.
