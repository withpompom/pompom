---
id: j7brncvhjg
tags:
  - research/world-models
---

# 晚上 debug 一个 off-by-one

actions 和 frames 之间 shift 了一步，prediction 全都错了。翻出 [[Debug checklist]] 又跑了一遍，结果发现 dataloader 里 action indexing 的问题。想起来之前 [[the off-by-one frame]] 的教训，这次 catch 得快一点。

annoyed 因为这是 stupid mistake，relieved 因为至少解释了为什么 latent dynamics loss 看起来还不错但 rollouts 烂得一塌糊涂。

```python
# 问题在这里
for t in range(len(frames)):
    obs = frames[t]
    action = actions[t+1]  # 哈？为什么 t+1
```

明天早上重新 train。
