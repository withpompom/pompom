---
id: wcw2eqyjqk
tags:
  - work/meeting
  - work/gripper
date: 2026-06-05
attendees: [Qiao Lin, Priya, Marta]
---

## 现象

Finger 2 漏气了，在 sync 时候才发现。压力降得很快，对着 soapy water test，看到气泡在 seam 这里冒出来，应该是 3D print 的时候产生的裂纹。不是接头的问题 - [[2026-05-07 Gripper sync pneumatics]] 那些都已经检查过了。这次的问题在 silicone 本身。

很烦，重新打印意味着要等模具重新固化。至少 Marta 说这次的 powder bed 状况比较好，所以翘曲应该不会太严重。

## Possible causes

最可能就是 print 参数的问题。Finger 2 的壁厚在那个位置只有 1.2mm，可能是冷却太快，或者是支撑结构撤除的时候施加了应力。也有可能是材料本身的气泡。

另一个可能是我们对 40 kPa 的要求太苛刻了 - [[2026-06-04 软体夹爪进度]] 里面提到过接头漏气的问题，但那是另一回路。这个 seam 漏是 structural 的，所以重做模具是必要的。

- [x] 拍照记录漏气位置
- [ ] 告诉 Marta 重新调整 print parameters
- [ ] 40 kPa 测试的时候记得用更敏感的 pressure gauge

## Next steps

重新打印 Finger 2，这次要特别注意 thin wall 区域的支撑结构。Marta 会调整 print angle，可能需要加更多 internal support，虽然这会增加后处理的工作量。

完成后在 40 kPa 下做个完整的 soapy water test，最好放个小时以上确保没有 slow leak。如果这次还有问题，就要考虑重新设计那个手指的 geometry，可能要增厚壁或者改 seam 的位置。

Tom 现在在忙 ablation，所以这个任务估计要我自己处理。周一问一下 Dr Okafor 有没有其他优先级的事。
