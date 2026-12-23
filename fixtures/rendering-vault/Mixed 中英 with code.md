---
id: rv13mx
tags: [research, 研究/世界模型]
---

# Mixed 中英 notes with code

今天把 latent-medium-v2 跑了 80 步的 horizon，re-plan 每 4 步一次，success rate 从 88% 升到 91%，但 GPU 时间翻倍（9.6 h）。

调用方式是 `rollout(model, state, actions)`，返回 discounted return；注意 `gamma=0.99` 是默认值，不要在 config.yaml 里重复写。

## Timestamp drift 的问题

Camera 和 force sensor 差了大约 30ms，控制器看到的是 past world。修复办法：在同一个 tick 读取两者，见 `firstSlip(grasps, firm = 1.5)` 和 [[Code in many languages#TypeScript]]。

- 第 1 步：把 `arm.local:/var/log/arm/` 的 log 拷下来
- 第 2 步：用 `jq '.results[] | .path'` 过滤
- 第 3 步：对比 r-005 和 r-006 两次 run 的 failure 数（9 vs 7）

混排的标点：English, 中文，English。数字 1,234.5 和 ５ 个全角数字１２３。版本号 v2.3.1-beta+20261009。日期 2026年10月9日 or 9 October 2026。

| 指标 Metric | r-005 | r-006 |
| --- | ---: | ---: |
| 成功率 Success | 91% | 93% |
| 计算 Compute (GPU h) | 9.6 | 9.8 |

一个很长的中英混合句子，看看换行是否自然：the planner exploits whatever the world model gets wrong，所以 uncertainty estimate 不是可有可无的 nicety，而是让整个系统保持诚实的关键（the thing that keeps it honest）。
