---
id: x0x0an6wyg
tags:
  - research/sim2real
---

sim 的结果挺好，但我越来越担心 real robot 上会崩。[[Sim-to-real gap|sim-to-real gap]] 的那些问题都在 - friction, latency, noise - 上次试过确实掉得很厉害。deadline 还有三周，其实应该直接 fine-tune 了，但我觉得还是先把 latency 测试做了，至少能知道到底差在哪。Tom 的 rollouts 从来没跑过完整的 episodes，就直接说能用，有点 sketchy。今天再拖一天可能不是最聪明的决定，不过比盲目 train 要好。
