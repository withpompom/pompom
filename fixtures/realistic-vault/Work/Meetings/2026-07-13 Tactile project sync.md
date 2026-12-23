---
id: zfz2f150r5
tags:
  - work/meeting
  - work
date: 2026-07-13
attendees: [Qiao Lin, Priya, Tom, Wei]
---

## Context

Long sync with Priya and Tom this morning on integrating tactile feedback into the learned world model. We've been spinning on this since the seminar back in June - [[2026-06-19 Seminar tactile sensing]] gave us some practical ideas about gel thickness and where to mount sensors in the gripper fingers. The main push now is: can we get tactile signals into the model in a way that actually improves prediction, especially for manipulation tasks where vision alone struggles.

Following up on [[2026-07-09 世界模型讨论]] where we shortened the prediction horizon to 16 steps as a baseline, Priya's already run some initial tests without tactile input. The error is still high around step 10-12 for contact-heavy tasks. We need tactile data in there, but integrating it cleanly is messy. Hardware talks to software talks to data processing talks to the model - a lot of failure points.

Spent most of the meeting on two problems: sampling rate misalignment and the token representation question. [[2026-07-13]] has my rough notes from the call.

## Hardware

We're using Xela uSkin sensors - three of them, one in each gripper finger. Each outputs a 16x16 taxel array at up to 100 Hz, though we've been running at 50 Hz in practice because of USB bandwidth constraints.

The camera (Intel RealSense) runs at 30 Hz, which is the real bottleneck. Priya suggested we could push it to 60 Hz if we drop resolution slightly, but that's a hardware change that needs testing.

| Component | Current rate | Notes |
|-----------|--------------|-------|
| RealSense D435 | 30 Hz | Main vision bottleneck |
| Xela uSkin (×3) | 50 Hz | USB 3 limitation |
| Gripper proprioception | 100 Hz | Joint angles and motor current |

The Xela sensors are actually fine at higher rates if we can solve the data pipeline problem. They've been sitting in the lab for two months and Wei's finally got them talking to ROS cleanly. The taxel values are 8-bit unsigned, so data volume is not really the issue - it's the synchronisation layer.

## Data sync problem

Here's the painful bit. We have three different clock sources essentially: camera, sensors, and robot control. Without hardware synchronisation, we're buffering everything and trying to match timestamps post-hoc. Jess suggested we could use a common external trigger, but that requires modifying the Xela driver and we don't have the source code cleanly available.

Current approach: buffer tactile at 50 Hz, buffer vision at 30 Hz, match on the robot's internal timestamp (which is reliable). This works for offline processing, but introduces latency - we're always a frame or two behind real-time. For the world model, that's actually fine. For future real-time feedback control, it's a problem.

Priya wants to try software synchronisation via ROS2 message filter first before we dive into hardware mods. If that fails, we'll push back on the hardware integration. Tom's skeptical it'll work cleanly but agreed to prototype it in the next week.

The other issue: data corruption. We've had three instances where the Xela buffer fills up and drops frames without telling us. Wei's added logging now, but we need a proper handshake in the driver.

## Interface sketch

Been thinking about how to represent tactile as tokens, similar to how we handle vision patches. Vision tokens are just flattened 3×32×32 RGB patches from a CNN encoder. For tactile, we could do something similar:

```python
# Rough sketch - not tested yet

class TactileTokenizer:
    def __init__(self, n_fingers=3, taxel_res=16):
        # Each finger's 16×16 taxel array -> single token via small CNN
        self.encoders = [CNN(in_channels=1, out_features=256) for _ in range(n_fingers)]
    
    def __call__(self, tactile_frame):
        # tactile_frame: {finger_id: (16, 16) pressure array}
        tokens = []
        for fid in range(3):
            token = self.encoders[fid](tactile_frame[fid].unsqueeze(0))
            tokens.append(token)
        return torch.cat(tokens)  # (3*256,) vector
```

The question is: do we interleave tactile tokens with vision tokens in the transformer sequence, or keep them separate? Priya thinks separate at first - simpler to ablate. Tom prefers interleaving because contact events are usually brief and vision needs context for what's happening. We're going to test both.

Also need to decide on temporal aggregation. Tactile is higher frequency than vision, so we could either:
- Downsample tactile to match vision (lose information)
- Stack multiple tactile frames into one super-token
- Use attention to let the model pick which tactile frames matter

Leaning towards option 3, but it's more complex.

## Decisions

- Proceed with ROS2 message filter sync as first attempt. If frame drops exceed 2%, we escalate to hardware sync.
- Separate token streams initially. Priya will train a small baseline this month.
- Tactile encoding via per-finger CNN, input size 256 per finger.
- Target prediction horizon stays at 16 steps for now.
- Wei to finish the Xela driver logging by end of week.

## Action items

- [x] Measure actual frame drop rate in current pipeline
- [ ] Priya: implement ROS2 filter sync (target: end of week)
- [ ] Tom: prototype both token interleaving schemes (2 weeks)
- [ ] Wei: add frame loss logging to Xela driver and test with real gripper motion
- [ ] Me: write up the token architecture spec more formally for the lab docs
- [ ] Schedule follow-up with Dr Okafor next week to update on progress
