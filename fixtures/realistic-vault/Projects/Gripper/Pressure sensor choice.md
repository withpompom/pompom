---
id: 702p7bdmst
tags:
  - project/gripper
  - hardware
status: done
---

## Requirements

The soft gripper needs to monitor chamber pressure to control grip force and detect slip. Operating range is 0 to 100 kPa (atmospheric to ~1 bar), which covers normal gripper actuation. Accuracy matters for closed-loop control: ideally ±2 kPa or better. The sensor must fit in a compact space near the gripper base and interface cleanly with our data acquisition board.

## Candidates

| Sensor | Range | Accuracy | Cost | Notes |
|--------|-------|----------|------|-------|
| MPX5100 | 0-100 kPa | ±2% | £8-12 | Digital I²C, surface mount, tight spec |
| BMP280 | 300-1100 hPa | ±1 hPa | £4-6 | Designed for altitude, overkill range, I²C |
| Analogue resistive | 0-100 kPa | ±5% | £2-3 | Requires conditioning, ADC, noisy |

The BMP280 has the wrong range - it's meant for atmospheric pressure sensing (altitude measurement). While it technically covers our operating point, the resolution at 0-100 kPa is poor and drift with temperature will be annoying. The cheap analogue sensor is tempting on price but adds noise and calibration headaches that aren't worth it.

The MPX5100 is a Freescale part that hits the sweet spot: 0-100 kPa matches our range exactly, I²C output is clean, and Freescale specs are reliable. Ratiometric output is $V_{\text{out}} = 0.2 V_{\text{dd}} + V_{\text{dd}} \times \frac{P}{100}$, so with 3.3V we get approximately 0.66 to 3.3V across our range.

## Decision

Going with **MPX5100**. It's precise enough for control, requires minimal signal conditioning, and doesn't add dead weight. Price is reasonable and we can order from RS.

Add two units to [[Parts list v3]] and budget time for proper [[pressure sensor calibration]]. I'll follow the calibration protocol from [[传感器标定|传感]] - ten point linear fit against a reference gauge should get us to ±1.5% error. Need to check temperature stability once we've set it up in the lab.
