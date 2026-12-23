---
id: 899nd2xxdk
tags:
  - paper
  - research/robot-learning
authors: Mandlekar et al.
year: 2021
venue: CoRL
read: 2024-02-27
---

Radhakrishnan et al.'s "What Matters in Learning from Offline Human Demonstrations" is the robomimic study. Read it because everyone in offline imitation cites it, and I wanted actual numbers before committing to their datasets for the gripper baseline. Turns out it's one of those rare papers that's useful precisely because it's thorough and skeptical. #paper

## Summary

The paper runs a huge empirical study on what actually matters when you do behavior cloning (BC) from human demos. They test different observation spaces (proprio only, camera images, different image crops), data collection methods (teleoperation, kinesthetic teaching), and dataset quality. The finding that surprises nobody in hindsight but validates what we suspect: the quality of your demonstrations and what you measure them with matters far more than which BC variant you use. They also release robomimic, a standardised benchmark with 150k+ demos across manipulation tasks (pick-place, insertion, tool use), which is why people cite it constantly.

The experiments are on a Franka arm in sim and real. Tasks are kitchen manipulation, reasonably close to what we care about with the gripper.

## Main findings

The key results:

1. **Demonstrator quality >> algorithm choice**. A better human doing teleoperation beats a mediocre demonstrator using kinesthetic teaching, even with a simpler algorithm. This is almost obvious once stated but the paper proves it empirically.

2. **Observation space is critical**. Image-based BC with a good crop around the end-effector beats proprio-only, but random crops or full camera views hurt performance. The model needs to focus.

3. **BC works fine if you engineer the input well**. They compare basic supervised regression BC against [[Implicit BC]] and fancier methods. Regression BC with good observations reaches 70-80% success on most tasks. Implicit models help on discontinuous tasks (like insertion, where you need to snap into a hole) but the gains are task-dependent.

4. **More data helps linearly until it plateaus**. Around 100-200 clean demos per task is enough for solid performance. Beyond that, diminishing returns unless your data is messy.

5. **Real sim-to-real gap is moderate**. Sim-trained models transferred to real with simple domain randomisation, success rate drops maybe 10-20% depending on the task.

The paper is honest about failure cases: multi-stage tasks with distinct phases confuse BC, and anything requiring significant adaptation during execution is hard.

## Table of results I care about

| Task | Obs type | Demos | BC success | Implicit success | Notes |
|------|----------|-------|-----------|------------------|-------|
| Pick-place | image (crop) | 200 | 88% | 90% | Crop around gripper crucial |
| Pick-place | image (full) | 200 | 62% | 71% | Full view almost useless |
| Pick-place | proprio only | 200 | 45% | 48% | Baseline, very limited |
| Insertion | image (crop) | 150 | 64% | 82% | Implicit BC shines here |
| Tool use | image (crop) | 300 | 71% | 73% | Needs more data |

The insertion results made me think about [[ACT and ALOHA]], which uses action chunking to reduce error accumulation on long horizon tasks. Different problem but similar intuition.

## Data quality lessons

Concrete takeaways for how we collect gripper demos:

- [ ] Standardise the camera view. We need a consistent crop showing the gripper and the object, not the whole scene.
- [ ] Collect demos from people who can actually do the task smoothly. One skilled person is better than three average people.
- [x] Test on a held-out subset during collection. We already do this but the paper validates it matters.
- [ ] Aim for 100-150 good demos per gripper task before investing in algorithm tuning.

The paper also emphasizes that **data heterogeneity kills performance**. If half your demos are teleoperated and half kinesthetic, the model averages them awkwardly. Pick one method and stick with it.

This relates to [[Diffusion Policy]] (Tom wants to try it on the soft gripper pick task), which claims to handle multimodal distributions better. But the robomimic paper suggests the real fix is less variability in collection, not fancier algorithms.

## Using it in the lab

Decision: we're using the robomimic datasets as a reference baseline for the first gripper experiments. The pick-place and insertion tasks in their dataset are close enough to what the gripper can do that it's worth benchmarking against. If our gripper BC model performs in that ballpark, we know we're not doing something obviously wrong.

Practically:

- [ ] Download robomimic and run their pick-place task in sim first.
- [x] Compare our observation preprocessing to theirs.
- [ ] Train a baseline BC-RNN on their data and check success rates.

For our actual gripper demos, I'll follow their protocol: fixed camera angle, teleoperation only (Sam will do collection), start with 100 demos per task. 

The paper also has good notes on evaluation: don't just run 5 seeds, run at least 20 rollouts per trained model because manipulation has high variance. 

See [[Robomimic notes]] for detailed reading notes on specific sections.
