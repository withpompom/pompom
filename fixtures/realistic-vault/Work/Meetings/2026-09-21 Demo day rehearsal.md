---
id: kbxekc5adc
tags:
  - work/meeting
  - work
date: 2026-09-21
attendees: [Qiao Lin, Priya, Tom, Wei, Marta]
---

Rehearsal went better than I expected but also worse in different ways. We ran through the whole thing this morning with everyone standing around the demo stations. At least now I know exactly what breaks.

## Running order

Tom starts at the entrance with the world model demo on the big screen - showing the learned latent space and how the robot predicts 5 steps ahead. Then visitors move to Priya's station (force control and compliance), then to our gripper station (that's me, Wei, and Marta rotating), then Dr Okafor at the end for the big picture talk. Should take about 2 hours total with 20-30 minute rotations per group.

See [[2026-09-28 Demo day 安排]] for the full setup - we're picking eggs and the soft toy, which went fine in practice before. The backup plan if the pump fails is to run the gripper on pre-recorded video, which honestly might be safer at this point.

## What went wrong

The gripper dropped the plum. Twice. First time I wasn't holding the base steady enough - my own fault. Second time the fingers just didn't close properly, seemed like a timing issue with the valve sequence. Wei thinks there might be air in the line but we bled it yesterday. Also the soft toy got squeezed a bit harder than ideal; the deformation isn't permanent but it's noticeable.

Tom's laptop - the one we're using for the screen in the demo room - completely lagged when running the full model checkpoint with the visualization. The 3D latent space reconstruction was stuttering, took like 500ms per frame instead of 60fps. He was running it with the old CUDA version I think. Could be a memory leak in the prediction loop too, haven't looked closely.

Marta kept having to explain the gripper design twice because visitors didn't understand the soft structure. I need a better one-liner for this. Right now I'm saying "variable stiffness fingers" but that doesn't land.

Dr Okafor's talk ran 15 minutes over. He's enthusiastic about the work but we don't have time for the full eigenvalue discussion.

## Fixes

- [x] Check the valve sequencing on the gripper - Wei's going to log the solenoid timings today
- [ ] Bleed the air lines again properly, use the manual valve this time
- [ ] Test on the actual plum we're using (that one's been sitting out, texture might have changed)
- [ ] Update CUDA drivers on Tom's laptop and profile the latent space viz code
- [ ] Simplify Tom's demo - maybe just show 2 prediction steps instead of 5, fewer visualizations
- [ ] Write a 30-second gripper explanation that actually makes sense to people who don't do robotics

For the explanation: maybe "our gripper has soft fingers that change stiffness - they're gentle enough for an egg but firm enough for an object that needs a tighter grip." That's clearer.

> [!warning]
> The soft toy is getting marked from the gripper tests. Either use a different backup toy or accept that it'll show some compression marks on demo day. Not a disaster but visible.

| Issue | Component | Status | Owner |
|-------|-----------|--------|-------|
| Gripper drop | Valve timing | In progress | Wei |
| Air in lines | Gripper hydraulics | To fix | Wei |
| Model lag | Visualization | Needs profiling | Tom |
| Script clarity | Presentation | Draft done | Me |
| Timing overrun | Talk | Needs cut | Dr O |

I should test the gripper more with actual plums this week. We practiced with some firm ones; the ones I bought Saturday are softer and might affect the grip pressure feedback.

## Script for visitors

Keep it simple for the gripper station:

"This is a soft gripper - the fingers are made of silicone and they change stiffness as we inflate them. Right now it's picking delicate objects like eggs and soft fruit, but by adjusting the pressure you can grip harder objects too. The robot learns how much pressure it needs using the world model that Tom showed you earlier. Watch how it uses tactile feedback to adjust mid-grip."

Then demo the plum pick, show the force sensor reading, maybe pick the egg after. Don't over-explain. People don't care about the valve mechanics.

## Checklist

- [ ] Practice the plum pick 10 more times with the actual fruit
- [ ] Fix valve timing (Wei)
- [ ] Profile Tom's world model code and optimize or simplify
- [ ] Run full rehearsal again on Thursday
- [ ] Print labels for all three stations so visitors know what to look at
- [ ] Charge all the laptops the night before
- [ ] Test backup video playback on the lab monitor
- [ ] Brief everyone on the script once more

Also need to check the [[2026-09-14 Lab meeting]] notes - did we decide on who's demoing what? I think it's confirmed but let me double-check with Priya about her station. And update [[2026-09-21]] with today's to-do list when I get back.
