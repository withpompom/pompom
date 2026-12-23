---
id: mzcakegsdz
tags:
  - paper
  - research/robot-learning
authors: "Johnson, Adelson"
year: 2009
venue: CVPR
read: 2025-02-20
---

## Idea

GelSight is camera-based tactile sensing. The sensor has an elastomer (usually silicone) on top with embedded markers or texture, plus a camera underneath looking up through the gel at the contact surface. When the gripper or finger touches something, the gel deforms, and the camera captures the change in marker positions or light patterns. You get high-resolution contact geometry - basically a topographic map of what you're touching. Really elegant compared to resistive or capacitive sensing.

Saw the Yale papers on this. The resolution is good enough to detect object geometry, texture, even slip. For manipulation, knowing contact shape could feed into our learned world models - better training signal than just force feedback alone.

## Hardware 细节

通常用白色或浅色的gel，嵌入彩色markers或用structured light。Camera in the base looking up. The interface between finger and gel needs to be optically transparent - they use optical gel or just rely on surface properties. Lighting can be tricky; you need consistent illumination of the contact area. Some designs use a ring light around the camera.

分辨率取决于gel厚度和camera质量。Thicker gel = lower resolution but more robustness. Papers typically go 3-5mm for the contact layer. The whole sensor ends up bulky though - you're fitting optics into a small space.

> [!warning]
> Cost and complexity compared to simple resistive sensors. And the gel surface degrades with use - repeated contact wears the markers off eventually.

## Fit with soft fingers

这是个问题。我们的soft fingers are built around compliant design - 气动驱动, 柔软的结构. 塑料gel的硬度会破坏这一点。Put a stiff elastomer layer into the contact surface and you've just made part of your gripper significantly stiffer. Trade-off between sensing resolution and the compliance properties that let soft grippers work well with delicate objects. Also jamming grippers sacrifice all compliance for robustness - completely different philosophy.

看过Wei's camera idea - embedding a tiny camera-based layer directly inside the finger instead of resistive strips. Conceptually similar to GelSight but miniaturized. Still has the stiffness problem though, and he said it doubles the finger cross-section, which is not practical.

Need to think about whether we actually need high-resolution contact geometry for our task. Check [[Soft grippers review 软体抓手|soft grippers review 软体抓手]] again on what sensing modalities are actually used in successful designs. Maybe GelSight is overkill, or maybe it's worth the tradeoff if we're doing complicated manipulation. Add to [[Tactile sensing reading list]].

See also: [[颗粒阻塞抓手]], [[Wei tactile idea]]
