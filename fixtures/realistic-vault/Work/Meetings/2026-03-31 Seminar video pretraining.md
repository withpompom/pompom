---
id: qxf2dqbef0
date: 2026-03-31
---

## Talk summary

Went to the seminar on pretraining robot policies from internet video. The idea is sound enough: collect massive video datasets, infer action labels from optical flow and object tracking, train a world model, then finetune on real robot data. They showed results on reaching and pushing tasks. #work/meeting

The speaker kept emphasising scale - millions of video frames, web scraping, minimal labeling overhead. Fair point that we're drowning in unlabeled video. Their model does learn reasonable priors about physics and object interactions. Better initialisation than training from scratch, obviously.

## What I'm sceptical about

The action labels are inferred, not ground truth. They're using differencing on bounding boxes and optical flow estimates. For their evaluation - reaching, pushing on tabletops - that's probably fine. But contact dynamics? Gripper compliance? Force control? I don't see how that transfers.

> "the model learns manipulation affordances" - maybe, but affordances for pushing a cup aren't the same as manipulating with a soft gripper. Contact is messy and local. Internet video doesn't capture the proprioceptive feedback we care about.

Also their test environments are clean, well-lit, single objects. I want to know what happens with clutter, occlusion, deformable objects. They didn't report that.

## Ideas for us

Could be worth trying pretraining on video for the reaching component - that's mostly kinematic and should generalise. But I'd want to build it separately, not just plug their weights in.

More interesting: use video for learning object dynamics priors only, not full policy. Let the gripper control learn from scratch or from sim. That seems more honest about what video can tell us.

Talk to Priya about whether we have time to experiment. Also need to revisit [[2026-03-26 Seminar]] notes - the soft gripper durability question might matter here if contact-heavy policies wear things faster.
