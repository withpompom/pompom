---
id: y38f55w3ar
tags:
  - research
---

# Why I distrust PSNR

Watched the soft gripper predictions blur into mush over 32 frames but still score 0.89 PSNR. The model literally lost the fingers, completely, gone, and the metric didn't care. It's just penalising pixel-level error, which means a blurry-but-smooth prediction beats a sharp one that gets the contact dynamics wrong. 

[[FVD is not enough]]: same problem, different angle. Need metrics that actually track what matters for control, whether the fingers and object state are recoverable from the prediction. Pixels are not the point.
