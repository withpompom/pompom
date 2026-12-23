---
id: 81erxbahfy
tags:
  - paper
authors: Huang et al.
year: 2022
venue: CoRL
---

# Inner Monologue

Closed-loop LLM planning paper - feeding back scene description + success signal in language. More elegant than [[SayCan]] (no separate value net), closer to how you'd actually instruct someone. But still feels fragile. Hallucination risk when the model has to parse its own failure modes. Not quite at the level of [[Code as Policies]] for grounding, different problem though.
