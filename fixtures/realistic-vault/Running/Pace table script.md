---
tags:
  - running
  - running/training
---

# Pace table script

## Why

Half marathons need [[Negative splits]] - running faster in the second half - but I always mess up the pacing. I'll aim for, say, 5:30/km for the first half then 5:18/km for the second, but when I'm tired I just run by feel and end up with the opposite. So I built a quick script to print out a physical pace table for each km, showing the cumulative time. Put it on my phone or wrist band and just... follow it.

Also learned from [[Pace maths]] that the conversions get fiddly, so automating the splits means less mental load on the road.

## Script

```python
def pace_table(goal_time_min, distance_km, first_half_pace_sec, split_reduction_sec):
    """
    Print km split targets with faster pacing in second half.
    goal_time_min: finish time in minutes (e.g., 92 for 1:32)
    distance_km: race distance (e.g., 21.1)
    first_half_pace_sec: pace per km in seconds for first half (e.g., 330 for 5:30)
    split_reduction_sec: faster pace per km in second half (e.g., 12 for 5:18)
    """
    halfway = distance_km / 2
    cumulative = 0
    
    print(f"Goal: {goal_time_min // 60}:{goal_time_min % 60:02d} | Distance: {distance_km} km\n")
    print("km | Cumulative Time | Split Pace")
    print("-" * 40)
    
    for km in range(1, int(distance_km) + 1):
        if km <= halfway:
            pace = first_half_pace_sec
        else:
            pace = first_half_pace_sec - split_reduction_sec
        
        cumulative += pace
        mins, secs = divmod(cumulative, 60)
        pace_m, pace_s = divmod(pace, 60)
        
        print(f"{km:2d} | {int(mins):2d}:{int(secs):02d}       | {int(pace_m)}:{int(pace_s):02d}")

# Example: 1:50 half marathon, 21.1 km, 5:15 then 5:06 per km
pace_table(110, 21.1, 315, 9)
```

## Output

Prints something like:

```
Goal: 1:50 | Distance: 21.1 km

km | Cumulative Time | Split Pace
----------------------------------------
 1 | 05:15       | 5:15
 2 | 10:30       | 5:15
...
11 | 57:45       | 5:15
12 | 62:51       | 5:06
13 | 67:57       | 5:06
...
```

Should port [[Garmin export]] to pull the actual splits from my watch, but for now I just write these down in my training log before the race.
