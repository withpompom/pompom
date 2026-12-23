---
id: 9bvzpz64ty
tags:
  - paper
authors: Chen et al.
year: 2020
venue: ICML
read: 2024-10-12
---

# SimCLR

Contrastive learning with huge batch sizes (4096!) and aggressive augmentations. The batch size is completely out of reach for us - single GPU budget means we're stuck at maybe 256-512. Worth understanding the approach but [[CLIP]] might be more practical for downstream tasks anyway.
