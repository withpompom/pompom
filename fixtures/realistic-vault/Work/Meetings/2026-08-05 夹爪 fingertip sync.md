---
id: 2chqczcq15
date: 2026-08-05
attendees: [Qiao Lin, Wei, Marta]
---

# 2026-08-05 夹爪 fingertip sync

## Texture 方案

Wei and Marta in today - reviewed fingertip texture options against the [[2026-07-15 Gripper 测试结果]]. Moulded ridges (纹理模具压成的) are still the best option, 抓取率 clearly higher on smooth surfaces. The bottle test showed we need texture to break the slip. Ridges work because they create micro-contact points.

但问题很明显：demoulding 会毁掉细节。The ridges chip or flatten when we pull the part from the mould. 讨论了几个方案：

| Option | Pros | Cons |
|--------|------|------|
| Thinner release coating | Easier demould | Risk of texture loss |
| Post-cure roughening | Simpler process | Inconsistent results |
| Different mould material | Better durability | Longer lead time |

Wei推荐试试release coating薄一点，maybe 10-15 µm instead of the 25 µm we've been using. Less protective but less drag on the ridges. 有点like walking a tightrope but worth trying.

## Demoulding

Looked back at [[2026-05-04 Gripper sync moulds]] notes - we had similar issues with the resin mould warping. That was a different material problem though. This time it's just the coating thickness making demoulding too aggressive.

Marta说可以改进demoulding jig，用更低的force或者分阶段pull. 加热mould slightly 也许会帮助 - makes silicone more compliant. Need to test without ruining a batch.

## Action items

- [x] Discuss texture trade-offs with team
- [ ] Trial thinner release coating on next batch (Wei to prep moulds)
- [ ] Measure ridge retention after demoulding - optical scan before/after
- [ ] Test demoulding temps: 室温 vs 40°C vs 60°C
- [ ] If thinner coating works, run full 20-sample test on bottles again

#work/meeting #work/gripper
