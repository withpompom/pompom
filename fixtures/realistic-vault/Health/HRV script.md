---
id: x3rh7fftcx
tags:
  - health/sleep
---

# HRV script

Been wanting to track sleep quality more carefully. The watch gives me body battery and sleep scores but they don't always match how I actually feel - [[Watch vs how I feel]] showed they're pretty unreliable. HRV (heart rate variability) might be better: lower RMSSD suggests tired/stressed, higher suggests recovered. Worth checking against my run schedule.

Grabbed the exported HR data from Garmin and wrote a small script to compute nightly RMSSD. The idea is to flag nights when recovery is poor, especially before hard sessions.

## Formula

RMSSD is the root mean square of successive differences in RR intervals (time between heartbeats):

$$\text{RMSSD} = \sqrt{\frac{1}{n-1} \sum_{i=1}^{n-1} (RR_i - RR_{i+1})^2}$$

measured in milliseconds. I'm computing it for the sleep window (roughly 23:00 to 07:00) using the raw 1-second HR data from the watch. Then plan to plot it day-by-day and overlay my run log - want to see if it dips after tempo runs or the long run.

## Code

```python
import pandas as pd
import numpy as np

def compute_rmssd(hr_series, sample_rate=1):
    """Compute RMSSD from HR time series (bpm)."""
    # Convert BPM to RR intervals (ms)
    rr_intervals = 60000 / hr_series.values
    # Successive differences
    diffs = np.diff(rr_intervals)
    # Root mean square
    rmssd = np.sqrt(np.mean(diffs ** 2))
    return rmssd

# Load watch export, filter sleep window, compute by date
df = pd.read_csv('heart_rate_export.csv', parse_dates=['timestamp'])
sleep_window = df[(df['timestamp'].dt.hour >= 23) | (df['timestamp'].dt.hour < 7)]
daily_rmssd = sleep_window.groupby(sleep_window['timestamp'].dt.date).apply(
    lambda x: compute_rmssd(x['bpm'])
)
```

## To do

- [x] Export data from Garmin Connect
- [ ] Align timestamps (watch can drift)
- [ ] Plot RMSSD vs calendar, overlay run days and intensity
- [ ] Compare against [[Heart rate zones]] data - see if zone 2 work affects recovery differently than threshold
- [ ] Maybe cross-check against the rosbag data pipeline from [[rosbag2 to parquet]] to see if I can do something similar with watch exports
- [ ] Two weeks of baseline before drawing any conclusions
