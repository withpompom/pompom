---
tags:
  - work/meeting
  - work/gripper
date: 2026-09-23
attendees: [Qiao Lin, Wei]
---

# 2026-09-23 Gripper final tests

## Setup

Final trial run before the demo next month. Used the new fingertips with the thinner release coating from [[2026-08-05 夹爪 fingertip sync#Demoulding]] - they survived demoulding without major texture damage this time. Followed [[Gripper test protocol]] exactly: 30 grasps across a range of objects, mix of soft, rigid, textured and smooth. Same test rig we've been using. Priya was there to log results. Room temperature, no special humidity control.

The new texture is much closer to what we wanted after the July issues with the bottle. Back then we could only manage 9/20 on smooth surfaces [[2026-07-15 Gripper 测试结果]], which was frustrating. This batch feels more consistent.

## Results

| Object type | Success rate | Notes |
|---|---|---|
| Soft objects | 8/8 | Fabric, foam, rubber. Perfect. |
| Rigid smooth | 7/8 | One slip with the glass cube. |
| Textured/rough | 10/10 | Wood, brick, sandpaper. Excellent. |
| Wet/damp | 2/4 | Water on the fingertips breaks grip. |

27 of 30 overall. Honestly quite happy with this. The fingertip geometry is working - the ridges are holding well and not peeling off mid-grasp anymore.

## Failure cases

All three failures were wet objects. Ball submerged in water - lost it halfway through lift. Wet sponge slipped. Damp towel was the only one that recovered mid-grasp, which was interesting. The texture helps with dry objects but gives us nothing with a water film in between. Need to think about this differently - maybe we're looking at the wrong material altogether for wet work, or the contact angle is just too bad.

Worth noting for the demo: we'll avoid water. If clients ask, honest answer is that dry is our sweet spot right now. Wet can be Phase 2.

Demoulding process still needs refinement but the coating is helping. Check with Marta about scaling this up.
