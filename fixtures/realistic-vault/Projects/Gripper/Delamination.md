---
tags:
  - project/gripper
  - hardware/silicone
status: active
---

# Delamination

## Symptom

After about 200 cycles on the test rig, the strain-limiting layer starts to peel away from the main finger body. It's not catastrophic at first - just the edges lifting slightly - but within another 50 cycles the whole layer delaminates and the finger loses its ability to control bending. The soft silicone underneath is fine, but it's useless without that outer constraint. Tested this three times now with different batches and it's consistent. The failure is always at the interface between the layer and the cast body.

![[Attachments/finger-mould.png]]

## Where it starts

The delamination begins at the tip and along the side seams, which makes sense - that's where stress concentrates during flexion. But I think the root cause is adhesion. We're bonding two cured silicone pieces with nothing but a thin layer of uncrosslinked polymer. It's not actually fusing; it's just surface contact. Over 200 cycles of repeated strain, that interface experiences shear stress that the adhesive can't handle.

When I cut open one of the failed fingers (see [[Gripper v1 teardown]] for details on the state of things), the layer hadn't even torn - it had cleanly separated, almost like it was never stuck. No material transfer, no deformation. Just unstuck.

The chamber wall itself was thinning, which probably makes this worse. The bending is more aggressive than I modelled, so the interface stress is higher than expected.

## What I tried

**Timing of bonding**: First thought was that the main finger wasn't fully cured when I applied the layer. Tried waiting 24 hours instead of 4 before bonding. Made no difference. Actually made it worse - the surface had more of a tacky skin that didn't bond well.

**Surface roughening**: Sanded the finger surface lightly with 400-grit before bonding. That helped a bit, gave maybe 40 more cycles, but still failed eventually.

**Plasma treatment**: This was the first real improvement. Used the lab's oxygen plasma for 30 seconds on both surfaces before bonding. The contact angle changed noticeably - silicone went from hydrophobic to hydrophilic. Got us to about 280 cycles. Better, but not stable enough.

- [x] Try oxygen plasma on cured silicone
- [ ] Try argon plasma (lower energy)

Looked back at [[Silicone casting recipe]] and the degassing procedure. Wondered if tiny residual bubbles at the interface were creating weak points. Degassed for longer, 5 minutes instead of 3. Marginal gain.

**Different primers**: Tried thinned silicone adhesive on the surface before bonding - basically priming with uncrosslinked polymer. That's when things changed. A thin layer, maybe 0.2 mm, applied to both surfaces, then waited 5 minutes before pressing the layer on. Got to 310 cycles on the first test.

Also tried a commercial silicone primer meant for industrial applications. Slightly better, 320 cycles, but it's overkill and adds cost.

## What helped

The combination that worked: plasma treatment + thin silicone primer + proper bonding timing.

> [!tip]
> Plasma for 30 seconds on both surfaces, apply thinned silicone primer to both (not too thick - you want it wet, not gummy), wait 5 minutes, then bond. Use light pressure and let it cure for 8 hours at room temperature instead of the usual 4.

Been running three test fingers with this approach and all of them are past 350 cycles now. One hit 420 before I stopped the test. The others still going.

The primer seems to work by creating a transitional material layer that bonds mechanically to the cured silicone and then crosslinks. It's not a perfect solution - ideally we'd be fusing the silicone properly - but it's holding.

The plasma treatment matters. Without it, even with primer, we only get to about 280. With it, the improvement stacks. I think the plasma roughens the surface at the nanoscale and makes it more receptive to the primer.

Bonding timing: can't bond immediately after plasma. If I wait too long (more than 15 minutes), the surface rehydrophobizes and we lose the gain. Window is about 10-15 minutes.

- [x] Document primer application technique
- [x] Test at 350+ cycles
- [ ] Test at 500+ cycles (ongoing)

## Still unsure

How stable is this really? 420 cycles is better than before, but I need to know the failure mode at higher cycle counts. Is it still delamination or does something else break first?

Also concerned about whether this scales. We're casting fingers by hand right now - the chamber walls are thick and uneven. When manufacturing is more consistent, the stress distribution changes. Might need to revisit the bonding strategy then.

And the primer adds complexity to the casting process. There's a small cost and it introduces another variable. Sam suggested just using a different elastomer for the outer layer entirely - something that bonds more aggressively to silicone. Haven't explored that yet. Would need to check if it has the right mechanical properties. 

Temperature cycling: haven't tested this at different temperatures. The lab stays about 20 degrees but robot grippers in the real world might see more variation. That could degrade the interface over time.

Came home, made some mapo tofu (麻婆豆腐), drank tea, felt better about the progress. 下周一问问 Okafor if we have budget to try polymer surface pretreatment. 小雨 said I'm overthinking this, probably right.

See also: [[浇注失败记录]]
