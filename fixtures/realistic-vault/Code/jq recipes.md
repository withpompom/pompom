---
id: sgnrkr81n8
tags:
  - code/tools
---

Pulled these three jq filters when exporting [[wandb sweeps]] results to process the JSON:

```jq
.[] | select(.summary.final_loss < 0.05) | {id, config, final_loss: .summary.final_loss}
```

Filter by threshold and grab just what matters. Also useful:

```jq
group_by(.config.lr) | map({lr: .[0].config.lr, avg_loss: (map(.summary.final_loss) | add/length)})
```

And for pulling the best run per seed:

```jq
group_by(.config.seed) | map(sort_by(.summary.final_loss) | .[0])
```

Keeps these in a scratch file so I don't have to remember the syntax every time.
