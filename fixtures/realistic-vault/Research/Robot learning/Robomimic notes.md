---
tags:
  - research/robot-learning
---

## Why I reread it

Needed to think through what we're actually optimizing for with the gripper data collection. Wei's batch was messy - lots of hesitations, jittering, a few outright failures. And we've been talking about whether to just collect more or to be ruthless about quality. Reread Robomimic's paper to ground this. Their systematic ablation study on what matters gives me more confidence about where to focus effort.

Also Tom keeps asking whether we should try IQL or other offline RL methods instead of BC. The paper has thoughts on this. #research/robot-learning

## Main findings

The Robomimic paper is essentially a large-scale study of offline imitation learning. They trained BC-RNN agents on a bunch of different robot tasks with different conditions varying:

- Observation type (state vs images, RGB vs depth, etc.)
- Data quantity and quality
- Algorithm choice (mostly BC variants, some offline RL)
- Reward signal at test time

Their key finding, somewhat counter-intuitive: *the quality and consistency of the demonstrations matters far more than which algorithm you use*. You can get a mediocre demonstrator and train with the fanciest offline RL method you want, and it won't beat a clean set of BC trajectories from someone who knows what they're doing.

This connects directly to [[Data quality over quantity]]. They found that removing poor demonstrations improved performance more than adding more poor ones. The paper doesn't quantify this exactly the way we've been thinking about it, but the direction is clear.

On [[Offline RL vs BC|offline RL vs BC]], they tried offline RL methods on some tasks but didn't find them consistently better than BC with good data. This is useful ammunition for not spending weeks tuning IQL when we could spend that time on collection.

Another point: for vision-based tasks, the choice of camera angle matters a lot. Not in a wild way, but a 10-15% performance swing depending on what you can see. They mostly use ego-centric or top-down views. For our gripper we're still figuring out where to mount the camera.

They also show that even a trained agent doing the demonstrations is usable, though human demos are usually better.

## Numbers worth remembering

- BC-RNN baseline reaches 70-85% success on most of their tasks with ~50 clean demonstrations
- Performance drops noticeably below 30 demos; gains flatten out above 100-150 if quality is consistent
- Removing the bottom 10-20% of demonstrations by some quality metric (they look at trajectory smoothness, success indicators) often outperforms adding 30% more raw data
- Image-based policies need roughly 3-4x more data than state-based to reach comparable performance
- They see maybe 5-15% performance improvement from offline RL over BC on well-curated data, but larger gaps on noisier data (still, the offline RL doesn't help enough to justify the tuning overhead)

For our soft gripper specifically: we're in the regime where every demo matters. Wei's 40 trajectories with annotations is probably worth more than a careless 80.

## What this means for our data

1. We should absolutely implement [[Dataset format conversion]] properly - getting trajectories into clean HDF5 with good timestamps is not premature optimization, it's foundational. When we discard a trajectory or re-weight a segment, we need to know exactly what we're keeping.

2. The decision to do a second collection pass focused on "smooth, successful grasps only" makes sense now. Robomimic suggests that 40 good ones beats 70 mixed ones. I'd rather do that than tune algorithms.

3. For observation space: we have RGB from the gripper camera and proprioceptive feedback (finger positions, touch). The paper's finding on camera angle suggests we should test 2-3 mount positions on the first batch before committing. Top-down might miss contact details that the gripper's own view captures.

4. State vs. images: we're probably state-based for now (gripper state is clean), maybe add RGB later for sim-to-real transfer practice. Not worth jumping to images yet.

5. On algorithm choice: BC-RNN is a solid first baseline. Don't bother with IQL until we have >100 demos and they're consistently good. Spend that effort on data instead.

## Code pointers

Robomimic's codebase is on GitHub (robomimic/robomimic). They have utilities for:

- Trajectory filtering and quality metrics (look in `utils/data_utils.py` and the evaluation scripts)
- HDF5 dataset handling - this is worth studying for [[Dataset format conversion]]
- BC and RNN implementations that are clean and well-documented

```python
# Basic BC training loop from their repo
from robomimic.algo import algo_factory
from robomimic.datasets import SequenceDataset

dataset = SequenceDataset(
    hdf5_path="data/gripper_demos.hdf5",
    obs_keys=["gripper_state"],
    seq_length=10
)

algo = algo_factory("bc_rnn", config=...)
algo.train(dataset, num_epochs=100)
```

Their evaluation is thorough - they report success rate, completion rate, and task metrics (for reach tasks: distance to target, etc.). We should set up something similar early.

One note from reading the code: their HDF5 structure uses "observations", "actions", and "dones" keys per episode. Worth matching that format from the start rather than converting later. More detail in [[Robomimic]].

The takeaway for us: focus on 50-70 pristine demonstrations over the next month, get [[Dataset format conversion]] solid, baseline with BC-RNN, then iterate on observation design. The algorithm is probably not the bottleneck right now.
