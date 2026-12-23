---
tags:
  - research
  - research/world-models
status: active
---

## Results 结果

[[Planning horizon sweep]] finished last night. Peak at h=12 with 78% success, then drops steadily - h=24 only hits 61%. Model error compounding, 没有惊喜.

但是重新看数据的时候发现另一个问题. Ran five seeds on the best config (h=12, lr=1e-3) and got this:

| Seed | Return | Success % |
|------|--------|-----------|
| 1    | 612    | 80        |
| 2    | 438    | 71        |
| 3    | 689    | 82        |
| 4    | 501    | 74        |
| 5    | 541    | 79        |

[[Seed variance]] is killing us. 410到690的范围，那意味着什么都说不了. Single-seed comparisons across h values? Completely meaningless. Should have done this earlier instead of being lazy.

## 感觉

Relieved the sweep actually ran without crashing (Tom的 dataloader bug 差点毁了一切). But also annoyed because now I need to rerun everything with 5 seeds minimum, and h=12到24 each took overnight. That's like... two weeks of compute time.

Priya's going to ask why we didn't catch this earlier. Dr Okafor too. Fair point. I knew about seed variance in principle but thought maybe world models would be more stable than RL policies. Apparently not - learned representations still noisy at this scale.

Also slightly frustrated because the h=12 result *looks* clean and I wanted to write it up. But claiming 78% from one seed when actual range is probably 70-84%? 不能做.

## Next

Rerun h=4, 8, 12, 16, 20, 24 all with 5 seeds each. Split across machines so it's maybe 1 week wall time instead of 2. Need to talk to Wei about the GPU schedule.

Also: revisit initialization. Maybe variance comes from early training instability, not the model itself. Worth checking before committing another two weeks.
