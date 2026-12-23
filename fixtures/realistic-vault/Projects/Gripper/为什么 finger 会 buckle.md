---
id: 4qhew2gddg
---

## 现象

Finger buckles sideways under high pressure, 特别是在 80+ kPa 时偏转角度 > 15°。不是向前弯曲的正常 bending，而是整个 finger 在 transverse plane 里歪掉。This happens even at pressures well below what should cause structural failure. Sam watched me test it yesterday and said it looks like the finger is "waving goodbye" - 不太准确但有点像。

#project/gripper #hardware

## Hypotheses

最可能的原因是外壁不对称。We have ribs on the inner side for bending stiffness (from [[v2 design changes]]), but the outer wall thickness is uniform. When pressure goes up, inner ribs constrain motion in the sagittal plane, so the strain distributes unevenly in the coronal direction. Outer wall gives way first on one side.

Second: the strain-limiting layer (limiting layer) is mounted too far off-axis relative to the neutral bending line. If we think of the finger as having bending stiffness $EI$ and the limiter adds constraint $k_l$ at distance $d$ from center, then for asymmetric load the effective restoring moment becomes:

$$\tau = EI \theta + k_l d^2 \sin(\alpha)$$

where $\alpha$ is the angle between load and limiter axis. Small asymmetries get amplified. And we've had issues with delamination (see [[Delamination]]) which might have made the limiter attachment point move.

Third, less likely: rib spacing is too coarse. Gaps between ribs might be buckling locally.

## Fix to try

Thicken the outer wall asymmetrically - add 0.5 mm to the sides, keep top/bottom at 2.5 mm (current spec from [[v2 design changes]]). Model this in FEA first before printing. 

Then re-center the strain-limiting layer attachment points. Need to measure actual finger geometry after curing, not assume symmetry from CAD.

Also want to try halving rib spacing from 8 mm to 4 mm and see if that helps. Might reduce bending range slightly but better than a finger that won't hold position.
