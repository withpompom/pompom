---
id: vwwrykbs63
tags:
  - research/robot-learning
---

Spent 5 hours yesterday debugging why the model was predicting massive action values that clipped immediately. Found it: computing action normalisation stats on the full dataset instead of train split only. Same mistake as [[Observation normalisation]] - need to isolate train split before calculating mean/std.

Fixed version:

```python
train_episodes = [ep for ep in all_episodes if ep['split'] == 'train']
actions = np.concatenate([ep['actions'] for ep in train_episodes])
action_mean = actions.mean(axis=0)
action_std = actions.std(axis=0)
```

Check this carefully when regenerating normalisation stats, especially after [[Dataset format conversion#Raw format]]. Tom made the same error last month on a different project, so maybe document it somewhere obvious.
