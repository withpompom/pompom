---
tags:
  - paper
authors: Radford et al.
year: 2021
venue: ICML
---

Radford et al, OpenAI. Vision transformer + text encoder trained on 400M image-text pairs via contrastive loss. CLIP learns aligned visual-semantic space without task-specific labels. Good for zero-shot classification but check if it generalizes to our gripper manipulation domain - might be overfitted to web imagery. Useful as backbone for world models, though latency matters for real-time control. Worth trying as baseline encoder before committing to custom training.
