---
tags:
  - cycling
---

## Script

Wrote a quick Python parser for the GPX files from my bike computer. Nothing fancy - just pulls the trackpoint timestamps and coordinates, calculates distances between points using haversine, filters out the stationary bits, then computes average moving speed. Also tallies up weekly distance because I want to see patterns.

```python
import gpxpy
from datetime import datetime, timedelta

def parse_ride(gpx_file):
    with open(gpx_file) as f:
        gpx = gpxpy.parse(f)
    
    moving_distance = 0
    moving_time = 0
    
    for segment in gpx.tracks[0].segments:
        points = segment.points
        for i in range(len(points) - 1):
            dist = haversine(points[i].latitude, points[i].longitude,
                           points[i+1].latitude, points[i+1].longitude)
            if dist > 0.0005:  # filter stops
                moving_distance += dist
                time_delta = (points[i+1].time - points[i].time).total_seconds()
                moving_time += time_delta
    
    return moving_distance, moving_time / 3600
```

## Results

Ran it across the past six months. Winter numbers are rough:

| Month | Avg moving speed (km/h) | Weekly avg (km) |
|-------|------------------------|-----------------|
| October | 18.2 | 52 |
| November | 16.8 | 38 |
| December | 15.4 | 28 |
| January | 17.1 | 35 |
| February | 18.9 | 48 |

The dip in Dec-Jan is depressing but predictable. Shorter days, wet, dark by 5pm. And honestly, I was chasing [[Strava]] times on the canal in autumn which made me tired and grumpy - the speed dropped as soon as I stopped caring about that. February's better because I've accepted I'm just riding to ride, not racing myself.

## Ideas

Should cross-reference this with the weather data from those dates. Also want to compare moving speed against elevation gain per ride - feels like I'm slower on the flat bits now than autumn, which doesn't make sense unless I'm just being lazy.

Maybe integrate this with [[Pace table script#Script]] logic to set weekly targets that actually account for seasonal variation rather than just hitting arbitrary numbers.
