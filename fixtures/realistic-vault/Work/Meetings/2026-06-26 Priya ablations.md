---
date: 2026-06-26
attendees: [Priya, Qiao Lin]
---

Priya brought the ablation results this morning. Latent size sweeps look sensible: 128-dim was undershooting (reconstruction loss still climbing at epoch 50), 512-dim overfits like mad on the validation set. The 256-dim run is the sweet spot - good reconstruction, generalises to held-out trajectories, and inference speed is still fine on the gripper controller.

Action chunking is messier. We ran 1, 2, 4 step chunks. The 2-step version helps with temporal coherence in contact phases without blowing up the action decoder. Tom's concern about compounding error (from [[2026-06-10 Reading group latent dynamics]]) doesn't seem as bad in practice, though we're only looking at 30-step rollouts. 4-step chunks collapse on longer horizons.

## Results so far

| Config | Recon loss | Val recon | Inference (ms) | Notes |
|--------|-----------|-----------|----------------|-------|
| 128-dim | 0.018 | 0.042 | 2.1 | Underfits |
| 256-dim | 0.014 | 0.019 | 2.8 | Best trade-off |
| 512-dim | 0.011 | 0.068 | 4.2 | Overfits badly |
| 2-step chunk | - | 0.021 | - | Stable |
| 4-step chunk | - | 0.089 | - | Fails long horizon |

## What to rerun

- [x] Confirm 256-dim + 2-step on the full dataset (training already done, just need validation metrics)
- [ ] One more seed with different initialization (Priya will handle this, ~48 hours)
- [ ] Test on the soft gripper sim before August 15 deadline per [[2026-06-22 Conference deadline plan]]
- [ ] Priya to write up methods section while waiting

We're treating 256-dim + 2-step as our submission config unless something breaks. Tighter than I'd like before a conference but it's defensible.

## Open question

Do we report the 512-dim overfitting explicitly or just stick with the ablation table? Might be worth showing as a cautionary note about model capacity. Priya thinks it strengthens the paper. I'll decide once I see the draft.

#work/meeting

See [[2026-06-26]] for the gripper issue that came up after this.
