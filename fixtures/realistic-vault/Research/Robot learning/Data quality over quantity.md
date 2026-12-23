---
id: 3a2kmkqcfm
tags:
  - research/robot-learning
---

# Data quality over quantity

## What I saw

After [[Wei data collection day]], I spent two hours going through the footage. Wei got 30 demos collected, which sounds good until you actually watch them. Maybe 15 were usable. The rest had the gripper approaching from weird angles, inconsistent grasp heights, or the object shifting mid-trajectory. Messy.

But here's the thing: the 15 clean ones trained faster and generalised better than when I tried using all 30. The model just learned the noise.

Talking to Priya about this. She ran a quick experiment: 50 hand-curated demos vs. 200 raw ones on the pick-and-place task. The 50 beat the 200 on held-out test grasps. Not by a huge margin, but consistent. The model was learning *what to do*, not *how to recover from mistakes*.

- [x] Verify this on our soft gripper task
- [ ] Document filtering criteria clearly

## Filtering rules

After watching enough demos now, I'm using a rough heuristic:

If the operator hesitates visibly (pauses mid-grasp, adjusts approach twice, corrects trajectory), discard it. These are the ones where the human is problem-solving live, not demonstrating the task. The model picks up on that uncertainty.

Also: any demo where gripper depth varies by more than 2cm across trajectories for the same object. Consistency matters.

- [x] Check Wei's 15 usable demos against this rule
- [ ] Get clearer on "hesitation" - maybe video speed analysis?

The boring ones, where the operator is just smoothly repeating the same motion, those are gold.

## Open question

How much of this is specific to manipulation? Priya says her vision work had similar patterns, but I haven't tested on our world model tasks yet. Need to think about whether hesitation in reaching for an object (physical skill) is different from hesitation in labelling or decision-making (knowledge).

Also: should I rebuild the [[Teleop data collection setup#Operator protocol]] to screen for this during collection, or keep it as a post-hoc filter? Marta and I agreed on 50-demo targets, but maybe better to aim for 40 clean ones than 50 mixed.
