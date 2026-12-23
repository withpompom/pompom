---
tags:
  - code/python
  - code/pytorch
---

# the off-by-one frame

## The weird symptom

We trained the policy on collected demonstrations for three weeks. The validation loss looked reasonable. I fed it back through the training pipeline - visual input from the rosbag2 recordings, actions predicted by the learned world model, and it was all passing through with sensible MSE numbers. But when we deployed it to the actual robot arm, it was a complete disaster. The gripper would close at the wrong moment, reach would be off by a step, and the whole trajectory felt like watching someone react half a second too late to everything around them.

Priya ran it twice thinking maybe it was just bad luck. Nope. Same thing. The policy had memorised something, but what it memorised had no relationship to what the arm actually needed to do.

I spent a full day staring at loss curves. Training loss, validation loss - both looked fine. The model was converging. But something was clearly broken in how we were feeding data to it or reading predictions from it.

## Dead ends

I checked the obvious things first. Was the camera calibration wrong? Pulled the intrinsics directly from the robot's config and re-ran inference. No change. Were we reading the action space correctly? Went through the URDF spec line by line. Position, velocity, gripper - all correct.

Then I thought maybe it was a pipeline issue. I'd built the conversion from [[rosbag2 to parquet]] and something could have gone wrong there - timestamp alignment, maybe? Went back through the script, checked that the action label was being aligned to the correct image frame by timestamp. It looked solid.

Started wondering if it was the DataLoader itself. Had had trouble with that before - [[DataLoader workers hang]] - and multi-worker loading can introduce subtle ordering bugs. Changed num_workers back to 0, retrained a small model. Still garbage.

Tried a completely different approach: took a single demonstration, fed it through the forward pass manually, watched the predicted actions frame by frame. And that's when I noticed something weird. The first few frames of predicted actions looked wrong, but then they settled into a pattern that seemed... offset. Like the predictions were always responding to what the arm had done one step ago, not what it was seeing right now.

## Finding it

Went back to look at how we were creating the dataset. In the preprocessing, we load the visual frames and action labels from the parquet file:

```python
frames = dataset['image'].values[:-1]  # N frames
actions = dataset['action'].values[1:]  # N actions, shifted forward
```

I'd done this deliberately - the action at time t should correspond to the effect of that action seen in the frame at time t+1. That's correct for learning a dynamics model.

But then in the model's training loop, when we're predicting actions for a policy, we're giving it frame at time t and asking it to predict what action to take. So the training target should be the action at time t, not t+1.

Except I'd never changed it. The entire three weeks of training had been asking the model: given frame t, predict the action from t-1. It wasn't learning to predict what to do; it was learning to copy what had already been done.

No wonder it was an off-by-one frame. It was literally one frame off.

## What I changed

Had to track through where the split happened between the world model training and the policy training. They're using the same data pipeline but need different indexing.

For the world model - predicting dynamics:

```python
# Frame t -> Frame t+1
state_t = frames[:-1]
state_next = frames[1:]
action_t = actions[:-1]  # action taken at t affects frame at t+1
```

For the policy - predicting actions:

```python
# Frame t -> Action t
observation_t = frames[:-1]
action_t = actions[:-1]  # action to take at time t
```

I'd mixed these up in the policy DataLoader. It was using the world model's indexing.

Fixed it, retrained overnight, and the next morning it was actually doing something sensible. The gripper closed when it was supposed to. The reach moved in time. The arm looked like it understood what it was looking at.

> [!warning]
> When you use the same data for different model types (dynamics vs policy), the labels need different alignment. Don't assume your indexing is correct just because the loss goes down.

Also added a sanity check to the dataloader - print out the first few (frame, action) pairs and manually verify that the action makes sense for what you see in the frame. Should have done that from the start.

## Feeling

Three days. Three full days of assuming the model was broken or the architecture was wrong or the data pipeline was corrupted, when the entire time it was just: off by one. By one!

But also relief, actually. It explains everything perfectly. And it's fixed now. The robot works. And [[晚上 debug 一个 off-by-one]] I'll never make that particular mistake again because now I'm paranoid about it, which is probably healthy for a researcher who trains models that move expensive hardware around.
