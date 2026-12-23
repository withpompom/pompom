---
tags:
  - research/sim2real
---

# Control loop latency

Measured end-to-end latency of 140 ms on the real arm vs effectively zero in sim. Probably explains the oscillation we've been seeing in closed-loop reaches. Breakdown: [[Camera latency|camera latency]] ~80 ms, compute + network ~40 ms, motor command execution ~20 ms.

Need to either add synthetic latency to the simulation or retrain the policy with actual delay. Tom's suggestion to shift observation frames backward in time might work but feels like a band-aid. See [[Sim-to-real gap]] for the full inventory of what's breaking.

```python
# rough measurement from last week
measured_latencies = {
    'camera_to_host': 0.082,  # s
    'inference': 0.035,
    'motor_driver': 0.020,
    'total': 0.140
}
```

#research/sim2real
