---
id: 0j6a25gm71
tags:
  - work/meeting
  - todo
date: 2026-10-01
attendees: [Qiao Lin, Priya, Tom]
---

# 2026-10-01 Paper submission sync

## Status

Met with Priya and Tom this morning. We're on track for submission next week - mostly. The core experiments are solid, ablations holding up, but the figures are a mess. Some plots from the gripper dataset still have the old normalisation (我之前的版本), labels are inconsistent, and Fig 3 needs redoing entirely because the learned dynamics predictions look worse than they actually are in the rollouts.

- [x] Confirm submission date with Dr Okafor
- [ ] Fix figures (my responsibility)
- [x] Assign related work section

## Remaining work

| Task | Owner | Due |
|------|-------|-----|
| Figures redo | me | Thursday EOD |
| Related work draft | Priya | Thursday |
| Methods section polish | Tom | Thursday |
| Full read-through | all | Friday 10:00 |

Priya 同意 take the related work section - she's been meaning to do a proper review of world models in manipulation anyway, so这次 机会不错。Tom's doing a final pass on methods, making sure the soft gripper constraints are clearly explained for people not familiar with our setup.

Friday morning 约好了 a read-through session, probably 2 hours. Need to catch any remaining issues before we submit Monday. Dr Okafor wants to review Saturday, so Friday evening I need to collate feedback and fix anything glaring.

## 分工

Me: figure redoing, final check on experimental details, coordinate the submission package. Also need to write the intro and discussion - 这两个 sections are still quite rough.

Priya: related work and abstract. She's been pushing for a stronger positioning against recent diffusion model stuff, 我们 probably agree on this.

Tom: methods, experimental setup descriptions, one of the ablation tables.

Wei's helping with minor fixes but he's leaving soon so 没有 assign him anything critical.

See [[2026-06-22 Conference deadline plan]] - we're actually on schedule. Feels weird given how chaotic it looked in June. Will debrief after submission and figure out what actually worked.

[[2026-10-01]]

Remind self to do a proper retro once it's submitted. [[2026-10-20 Paper submission retro]]
