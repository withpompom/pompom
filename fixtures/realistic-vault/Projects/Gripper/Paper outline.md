---
id: ejw85s5fnc
status: draft
---

# Paper outline

## Story

Soft grippers are great for delicate things but the control is hard - you can't just command position like rigid robots. We're saying: learn a world model (image + pressure) that lets you predict what happens when you change finger pressure, then use that to plan grasps. The point is that pressure is easier to control than finger position in a soft gripper, and the model learns the relationship between pressure and grasp stability.

Novel bit: we show that a learned model trained on our gripper's sensor data generalises to novel objects better than hand-tuned pressure schedules. Also the gripper design itself - we went through three iterations of the casting process to get consistent finger stiffness, which nobody really talks about.

Scope: one gripper, lab objects, sim-to-real gap acknowledged but not solved. We're not claiming this beats everything. Just that it works and the approach is sound.

## Sections

1. **Introduction** - soft grippers, control difficulty, world models as a solution. Cite standard stuff on learning-based manipulation.

2. **Gripper design** - silicone casting, finger geometry, pressure sensor placement (three per finger, why), range 0-100 kPa, response time. Include photos of v3 prototype A. Mention v1 and v2 failed because (a) inconsistent curing and (b) sensors in wrong places.

3. **Data collection** - objects we use (mug, egg, sponge, orange, screwdriver), how we collected trajectories, pressure and RGB camera, 20 Hz. Maybe 500 successful grasps total. The messy bit about labelling success.

4. **World model** - standard architecture (maybe just CNN + MLP for pressure prediction), trained on pressure sequences and images. Loss function. Explain [[World model 接口]] - what the gripper actually outputs and what the model expects.

5. **Control** - how we use the model to plan: either CEM or just shooting method, sampling pressure trajectories and predicting success, then execute best one. Keep this short.

6. **Experiments** - closed-loop grasping on held-out objects. Table of success rates (see [[Grasp success table#观察]]). Comparison to baseline (constant pressure schedule that Tom tuned by hand). Ablation: model trained only on one object vs all objects.

7. **Discussion** - limitations (only lab setting, only five object types), future work (sim-to-real, more complex shapes, online adaptation).

## Figures I need

- [x] Gripper CAD and photo of v3
- [ ] Sensor placement diagram (cross-section of finger)
- [x] Example grasp sequence (images + pressure plot over time)
- [ ] World model architecture diagram
- [ ] Success rate bar chart - ours vs baseline vs ablation
- [ ] Confusion matrix or failure analysis (dropped vs slipped vs other)
- [ ] One or two nice grasps of each object (photo grid)

Priya said the figures need to be clean. Going to iterate on these with her.

## Claims I can actually support

- The gripper design is consistent across fingers now (show std dev of sensor response, v3 vs v1). Already measured this.
- The learned model predicts success better than a hand-tuned heuristic on novel objects. Have the data from [[Grasp success table#观察]].
- Pressure is a useful control signal for soft manipulation. Obvious but we show it empirically.
- The model learns something about object properties from images and pressure feedback. Can show this by looking at what it predicts went wrong.

What we **cannot** claim:
- This works on arbitrary objects (we tested five, not convincing)
- This is better than other learning approaches (we didn't compare to, e.g., reinforcement learning or other world models - too much work)
- It scales to real pick-and-place in the wild (it doesn't)

## Cut list

If we're over page limit:

- First to cut: most of the related work section. Keep only the three most relevant papers. See [[Related work table]] - need to actually write this.
- Then: detailed sensor specifications (just say "three pressure sensors per finger, calibrated")
- Then: the ablation study (it's nice but not essential). Keep main results.
- Then: discussion of v1/v2 failures. It's interesting for us but readers don't care.
- Last resort: shrink experiments to just the success table, drop the failure analysis plots.

**Deadlines:**
- [ ] Draft sections 1-3 by end of March
- [ ] First full draft by mid-April
- [x] Send to Dr Okafor (need demo anyway, see [[周会 with Dr Okafor#Feedback]])
- [ ] Final version for conference by mid-May

#project/gripper

Talked to Marta about printing costs for the gripper figures - she's OK with it. Tom's been helping with the baseline tuning, which took longer than I thought. Need to check with Wei if the casting protocol is documented well enough for someone else to reproduce.
