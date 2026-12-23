---
project: Soft gripper
---

## Setup

Using the Franka for teleop demos. Got the basic rig working: operator station with the VR controllers, arm responds pretty smoothly. Three RGB cameras (front, side, wrist) plus the gripper proprioception. The soft gripper tactile sensing is separate - see [[Tactile in the world model]].

Named the files sensibly: `{date}_{task}_{episode_num}.h5`. Keeps things organized when we're collecting 50 episodes per day per task. Full details in [[Teleop data collection setup]].

## Problems so far

Camera sync is still annoying. Framerate drops sometimes when all three cameras write simultaneously. Tom says it's a USB bandwidth thing but we've tried everything obvious. Might just accept 29fps instead of 30 and move on.

Operator fatigue is real. Tried collecting 60 episodes yesterday and by episode 45 I was making sloppy grasps. The VR controllers get heavy after an hour. Agreed with Marta on 50 per day as the hard limit - quality over quantity for the world model.

The wrist camera sometimes gets occluded by the gripper jaw during certain orientations. Angle needs adjustment but haven't had time to remount it properly.

## Checklist

- [x] Test sync with dummy records
- [x] Script episode naming and automatic numbering
- [ ] Fix wrist camera angle
- [x] Set 50-episode cap and tell team
- [ ] Get better operator instructions (Wei keeps resetting gripper mid-episode)
- [ ] Try frame rate adjustment if sync persists
- [ ] Collect baseline 200 demos for each primitive task

#research/world-models #todo

Still missing good tactile data from earlier sessions. The gripper sensor drift is a problem for training - only have 40 minutes of clean readings so far. Need to figure that out before we can properly fuse tactile into the latent space.
