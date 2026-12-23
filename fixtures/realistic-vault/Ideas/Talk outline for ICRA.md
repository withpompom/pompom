---
tags:
  - writing
---

## Story in one sentence

We learn a forward model from robot interactions, use it to imagine manipulation futures, and find that this simple approach generalizes better to novel objects than behaviour cloning, especially when things go wrong.

## Timing

- Intro + motivation (1.5 min): Why predict the world instead of copying behaviour? Brief nod to [[Imitation vs prediction]]. The soft gripper is a natural testbed because it fails in interesting ways.
- Method (2.5 min): Forward model architecture (3-layer MLP, proprioception + camera features as input). Training on 200 interaction sequences. Planning via CEM. Keep this section lean - people care about results, not ReLU counts.
- Experiments (5 min): Manipulation of 12 diverse objects (seen + unseen). Comparison against BC baseline. Success metrics: grasp stability, placement accuracy, recovery from slip. Show the failure modes that motivated this work.
- Failure analysis (2 min): Where does prediction win? Mostly on [[Gripper failure taxonomy#Categories]] like creep and sensor drift - cases where the model learns a corrective signal. Not magic.
- Close (1 min): Open questions. What does the model actually learn about physics? Future work on visual servoing.

Hard stop at 12 min. Questions will overrun anyway.

## Demo videos

Need to finalize by end of next week.

- [ ] Grab the clearest success sequence from unseen object set (the tomato gripper test worked well, no slip)
- [ ] One explicit failure recovery: gripper loses contact, model predicts it, corrective action happens. This is the story.
- [ ] Brief side-by-side BC vs prediction on same object under perturbation. The prediction model should stay smoother.
- [x] Already have the slow-mo slip footage from Wei's June trials - use this as intro motivation

Video editing: Marta knows DaVinci, can help with labels and colour grading. Ask her this week. Need subtitles for audio.

## Likely questions

**Q: How is this different from model-predictive control?** They will ask this first. Answer: MPC usually assumes a given dynamics model. We learn it end-to-end. Cleaner, but also messier - we absorb model errors into the policy. Honest answer: both approaches have trade-offs.

**Q: Why not a transformer / diffusion model / [latest thing]?** I expect this from the ML crowd. Answer: Simplicity is the point. 3-layer MLP trains in 2 hours, interprets easily, transfers. We're not chasing SOTA architectures, we're chasing understanding. Can mention that Tom is exploring RNNs for temporal structure now.

**Q: Gripper is soft, model might not work on rigid manipulators.** Likely from the manipulation people. Fair point. Answer: Yes, the deformable dynamics are why this domain is hard and interesting. Rigid arms are actually easier for learning because the kinematics are stiffer. Prediction should generalize better there, not worse.

**Q: How sensitive is planning to model errors?** They'll push on robustness. Honest: we use CEM with 200 particles and 4 iterations, which is pretty forgiving. The margin of safety is there, but it's not principled. Worth a follow-up project.

**Q: Sample efficiency compared to...** (some other method). We don't have direct comparisons to PlaNet or other work - this is a gap. Deflect slightly: our dataset is only 200 sequences but dense per sequence. Different regime. Don't oversell.

## Practice schedule

- [ ] Full run-through with Priya and Tom, Thursday afternoon. Let them interrupt. Priya is sharp on technical detail, Tom will ask naive questions that matter.
- [ ] Dry run alone with slides Tuesday morning (camera on, record it, watch back). Kills the nerves.
- [ ] Dr Okafor wants to see it Wednesday. He'll push on the claims and motivation. Prepare for the "so what" question - the answer is that we're building towards manipulation that adapts in the wild, and this is a necessary step.
- [x] Read the other papers in the session. Already done.

| Section | Time | Status |
|---------|------|--------|
| Intro + motivation | 1.5 min | Written, needs video |
| Method | 2.5 min | Slides done |
| Experiments | 5 min | Need clean plots |
| Failure analysis | 2 min | Draft only |
| Close + questions | 1 min | Placeholder |

Feeling anxious about the method section - it's sparse and people will have questions. That's okay. Better to be clean and let them ask than to over-explain. The demo is what sells it anyway.

#writing
