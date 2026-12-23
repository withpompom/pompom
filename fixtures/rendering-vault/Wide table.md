---
id: rv05wt
tags: [reference]
---

# Wide table

A comparison that grew a column every time someone asked a question. Twelve columns, some cells long.

| Run | Date | Model | Horizon | Re-plan every | Ensemble | Pads | Table surface | Success | Failures | Compute (GPU h) | Notes |
| --- | :---: | --- | ---: | ---: | :---: | --- | --- | ---: | ---: | ---: | --- |
| r-001 | 2026-09-01 | latent-small-v1 | 50 | 50 | no | stock silicone | laminate, clean | 61% | 39 | 0.4 | Baseline. Drops mostly in the last 10 cm, as the arm slows down near the bin. |
| r-002 | 2026-09-03 | latent-small-v1 | 50 | 8 | no | stock silicone | laminate, clean | 79% | 21 | 1.1 | Re-planning helps most when the object moves after the first touch. |
| r-003 | 2026-09-05 | latent-small-v1 | 50 | 8 | 5 models | stock silicone | laminate, clean | 88% | 12 | 2.3 | Disagreement penalty on; the planner avoids grasps near the edge of the training data. |
| r-004 | 2026-09-09 | latent-medium-v2 | 80 | 8 | 5 models | rubber, ridged | laminate, dusty (not cleaned for a week, on purpose) | 84% | 16 | 4.9 | Dust costs about four points. The ridged pads recover two of them. |
| r-005 | 2026-09-12 | latent-medium-v2 | 80 | 4 | 5 models | rubber, ridged | felt | 91% | 9 | 9.6 | Best so far, at twice the compute. Felt changes the slip curve completely; see the long essay. |
| r-006 | 2026-09-14 | latent-medium-v2-with-force-head-and-timestamp-fix | 80 | 4 | 5 models | rubber, ridged | felt | 93% | 7 | 9.8 | Timestamp drift fixed: camera and force read on the same tick. |

A narrow table after it, for contrast:

| Pads | Hold (N) |
| --- | ---: |
| silicone | 2.0 |
| rubber | 2.4 |
