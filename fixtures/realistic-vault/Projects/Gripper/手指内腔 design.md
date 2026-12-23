---
tags:
  - project/gripper
  - hardware
version: v3
---

## 腔体形状

V3 的手指内腔还是要重新设计。目前的矩形通道太简单，pressure distribution 不均匀，指尖那边容易鼓成一团。想试试 tapered chamber，从根部到指尖逐渐变窄，这样 contact 能更 controlled。Priya 说可以试试参考一些 biological tendon routing 的想法，但我觉得太复杂了。

关键是要在柔软性和 structural integrity 之间找到平衡。加太多 ribs 会让手指太硬，lose掉那种 compliance 的感觉。但完全没有支撑的话，silicone 就会在内压下胀得没样子。[[v3 的想法]] 里面提到的尖指设计需要的是更 precise 的腔体控制。

## Rib spacing

Currently testing 4mm 和 6mm spacing。4mm 的版本握东西时确实 control 更好，但 print quality 明显下降，很难清理。6mm spacing 打印容易得多，但 finger bending profile 就变得有点 uneven，特别是在握小的球体时。

想做个 3D parametric model，试试 variable spacing - 根部密一点（5mm），中间 6mm，指尖那边可能要 3mm。这样既能用现在的 print settings，又能改进 tactile response。Tom 说这样会让 core removal 更麻烦，但总得试试。

## 打印 core 的问题

This is the real headache. 按照 [[Mould print settings]] 的参数，现在 core 和 outer mould 一起打印，但 core 的细 ribs 经常打不好。0.12mm 层高对 rib 支撑来说太粗了，而且 100% infill 的时候 nozzle 过流，细节全毁。

核心问题是 core 需要单独打印，这意味着整个工作流要重新组织。Wei 建议用 dissolvable support，但那样成本就上去了，而且还要买专用的材料。

Maybe 就先接受 rib 打印质量不完美，事后手工修的成本不是太高。下周打 3 组样品，仔细记录 post-processing 时间。如果 cleanup 花不超过 20 分钟，就值得继续用现在的方案。
