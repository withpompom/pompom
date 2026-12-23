---
status: draft
project: World model paper
---

## Claim

The key insight is that world models for manipulation are smoothing over contact dynamics - the critical instants when the gripper touches or grasps an object. Standard latent models trained on pixel reconstruction loss treat contact moments like any other, but they're not: they're discontinuities in the dynamics that matter for planning. We claim that adding a contact-aware auxiliary loss during training - specifically a small head that predicts contact events from the latent representation - forces the model to preserve contact information and leads to better planning performance on real gripper data. This should show up both in planning success rates and in improved intermediate rollout accuracy at the critical early timesteps where contact happens.

The target is a workshop paper (October deadline) showing this on our soft gripper dataset. Not a massive claim, but solid and actionable.

## Sections

**Introduction and motivation**: One paragraph on why manipulation planning with learned models is hard - sample inefficiency, sim-to-real, etc. Then focus down: existing world models work okay for reaching but fail at grasping because they don't preserve the contact mechanics. One or two references to recent RSSM and transformer world model papers. Keep it tight.

**Method**: The contact-aware latent approach. Start with the standard RSSM architecture we're using (or transformer - still deciding). Then describe [[Contact-aware latent]]: add a small auxiliary head that takes the latent z_t and predicts whether contact happens at t+1, trained with binary cross-entropy. Weight it lightly in the total loss (maybe 0.1x) so it doesn't dominate. The intuition: forces the latent to encode contact state. Cite any relevant contact-prediction papers if there are obvious ones; if not, frame it as a simple baseline idea.

**Evaluation**: Use [[Eval protocol draft]] - held-out test set of 200 episodes, run over 5 seeds. Main metric is planning success rate (gripper achieves grasp and lift). Secondary metrics: rollout prediction error at 1, 8, and 32 steps (should see improvement at short horizons), and contact-event F1 score from the auxiliary head. Compare three baselines: standard RSSM, transformer world model, and TD-MPC2 (our upper bound). Brief note that we're also comparing to a non-contact-aware version of each to isolate the contribution.

**Experiments**: See below.

**Results**: We'll know what goes here once we run things. Expect the contact-aware variants to lift success rates by 3-5 percentage points. The transformer already does well; RSSM might benefit more. TD-MPC2 is strong but requires more interaction data to train.

## Experiments needed

- [x] Get contact labels from gripper logs (done last month)
- [ ] Re-train RSSM with contact auxiliary head, 5 seeds
- [ ] Re-train transformer world model with contact auxiliary head, 5 seeds
- [ ] Run planning success evaluation on both, [[Eval protocol draft]]
- [ ] Analyze rollout error curves - where does contact-aware win?
- [ ] Extract contact-event F1 from learned auxiliary heads
- [ ] Update [[Results table v3#To rerun]] with full results
- [ ] Write figures (see below)
- [ ] Draft text and pass to Sam for proofread per [[Deadline plan#This week]]

The timeline is tight. We need all runs done by mid-September to have time for figure work and writing.

> [!warning]
> Seed 3 of the transformer baseline in [[Results table v3#To rerun]] is still an outlier (84% vs 78% mean). Don't include it without checking the logs - might be a data leak or a checkpoint issue. Rerun if time allows.

## Figures

**Figure 1**: Planning success rate (bar chart, 5 seeds ± std) for all conditions. Three methods (RSSM, Transformer, TD-MPC2) × two variants (with and without contact loss). Makes the contribution clear at a glance.

**Figure 2**: Rollout prediction error (MSE in pixel space) as a function of rollout horizon (1 to 32 steps). One line per method, both variants. Should see contact-aware versions diverge upward around step 4-8 (where contact usually happens in our tasks) and stay lower. Inset: zoomed to early steps.

**Figure 3**: Qualitative examples - 2-3 gripper rollouts from contact-aware model vs baseline, showing predicted vs actual contact frames. Maybe a 2x3 grid of frames. Visual proof that the model is tracking contact.

**Figure 4** (optional, if space): Contact-event F1 score across the three methods. Bar chart, 5 seeds ± std. Probably all pretty high (contact is binary and clear in gripper data), but good to report.

## Risks

**Risk: Contact loss doesn't help much.** Planning success is already decent (74-78%). The improvement might be 1-2%, which is noisy and not compelling. Mitigation: we're hedging by also looking at rollout error curves, which should show the benefit more clearly. And honestly, if it doesn't help, we'll say that - negative results are fine for a workshop.

**Risk: We don't finish runs by mid-September.** Training is slow and we have other projects. Mitigation: prioritize RSSM contact first (faster to train), then transformer. If we run out of time, drop TD-MPC2 from the paper; it's more of a sanity check anyway.

**Risk: Outlines look overambitious.** Scope creep happens. Stay focused: this is about contact-aware latents for planning success. Don't chase auxiliary metrics or architectural variations. #research #idea

**Risk: October workshop is smaller than expected and doesn't take the paper.** Have a backup plan to submit to a vision or robotics workshop in late autumn. The work is solid enough.
