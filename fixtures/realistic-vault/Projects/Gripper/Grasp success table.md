---
id: wmn4dez7c7
tags:
  - project/gripper
version: v3
---

## Results

十次试验每个对象。v3 prototype A 的表现如下:

| Object | Success | Notes |
|--------|---------|-------|
| Mug | 10/10 | See [[Test log 2 April]] |
| 鸡蛋 | 9/10 | [[抓鸡蛋测试]] - one crushed |
| Sponge | 8/10 | Deforms unpredictably |
| 橘子 | 7/10 | Slip at higher pressures |
| Screwdriver | 6/10 | Handle too narrow for fingers |

Mug 和 sponge 表现比较稳定。但 [[Success rate is not enough]] - 只看成功率太片面了。需要记 time to completion, regrasps, failure modes。橘子和 screwdriver 的失败模式不同，不能混在一起讨论。

## 观察

Sponge 的失败很奇怪。看起来是压力不均匀分布，某一侧的手指先接触然后整个 sponge 就歪了。可能是 compliance model 的问题，或者 pressure feedback 不准。鸡蛋那次失败也很明显 - 我能听到壳碎了的声音，说明 pressure control 的反应时间太慢。

橘子最有意思。皮很滑，但不像单纯的 slip。感觉是 gripper 在挤压的时候，果肉往两边压出去，然后皮就滑开了。可能需要更高的 contact area。

Screwdriver 纯粹是 mechanical issue - 把手太细，三个手指无法 wrap around。但这也说明不是所有的物体都适合这个设计。

## Next objects

需要测试：
- Different sizes 的 mug - 试试直径 10 cm 和 15 cm 的
- 湿润的物体 - wet sponge, wet cloth
- 刚从冰箱拿出来的物体 - condensation 会影响吗
- Harder 的蛋 - 煮熟的鸡蛋，鹌鹑蛋
- 真正的不规则形状 - 螺母，玉米粒

也想测试球形物体，但先把这些做完。下周跟 Priya 讨论一下 sponge 的 deformation model。
