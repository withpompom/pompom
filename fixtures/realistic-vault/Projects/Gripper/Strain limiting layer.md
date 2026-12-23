---
id: rgkdgff48s
tags:
  - project/gripper
  - hardware
version: v2
---

Trying three materials for the inextensible bottom layer of the soft finger. The layer needs to prevent radial expansion while allowing bending, so it has to stay bonded and not fray or curl at the edges during operation.

## Candidates

Paper: thin kraft paper, ~0.2 mm. Cheap and easy to handle. Bonds well with the silicone but starts to degrade after a few compression cycles. Gets soft and compresses, defeats the purpose.

Fibreglass cloth: 0.3 mm woven. Strong, doesn't degrade, good friction. The problem is edges. Even with careful cutting, the warp and weft fray within a few handling steps. Very annoying to work with. The fraying catches on things during assembly.

PET film: 0.15 mm polyethylene terephthalate. Clean edges, no fraying, chemically stable. Doesn't bond as reliably to the silicone. We've had issues with slipping under load.

## Bonding

The cloth bonds best if we apply a thin layer of uncrosslinked silicone primer to the finger body first, let it sit for 15 minutes, then bond the cloth with regular cure silicone. This gives good adhesion. But the fraying is still a problem at the edges.

I tried sealing the cloth edges with a thin epoxy resin coat. Took too long to cure and made the edges too stiff. The PET film doesn't need this, which is an advantage, but the bond strength is weaker.

For the paper, the degradation is the real issue. After about 50 cycles of inflation to 0.6 bar, it starts to compress noticeably and the layer loses its function.

## Result so far

Going with the cloth for now. Seal the edges more carefully using a narrower epoxy stripe, only along the perimeter where it actually contacts the outer wall. This should prevent fraying without over-stiffening.

Need to monitor for [[Delamination|delamination]] during testing. If we see separation at the interface, might need to revisit the primer approach from [[v2 design changes]].
