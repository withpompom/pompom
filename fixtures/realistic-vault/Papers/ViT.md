---
tags:
  - paper
authors: Dosovitskiy et al.
year: 2020
venue: ICLR 2021
read: 2024-10-02
---

Split image into 16×16 patches, flatten to tokens, feed through plain transformer - dead simple but needs massive amounts of data. That's why [[DINOv2]] matters so much for us; frozen features actually work for depth and segmentation without fine-tuning. Basics are in [[Attention Is All You Need|attention Is All You]], obviously, but the insight here is just doing what the paper says: no convolutions, no inductive bias, just scale and data.
