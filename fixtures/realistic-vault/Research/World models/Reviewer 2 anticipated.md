---
id: v27de39z06
status: draft
project: Paper 2
---

## Likely objections

Single real robot experiment. They will say we only tested on one gripper instance, so generalization is unclear. Small dataset - 2k trajectories is not enough to compete with methods trained on 50k+. No comparison to TD-MPC2, which is the obvious baseline now. The contact-aware loss is incremental. Model is not actually learning contacts, just overfitting to gripper-specific dynamics. Latent space analysis is weak.

## Answers

One gripper is honest given our lab resources, but the point is the learned model works *at all* on a soft system where pixel-space methods fail. Generalization to new instances is a fair question for [[Paper 2 outline]] - we can test sim-to-real transfer instead. 2k trajectories: we are not competing on scale, we are competing on sample efficiency and applicability to underactuated systems. That is the contribution. [[TD-MPC2 comparison]] shows why we cannot just run their method on our tasks - decoder-free latent space and MPPI planning are different design choices, not worse ones. The contact loss is not incremental if it actually improves planning success. We need to measure that carefully. On overfitting: ablate the auxiliary loss and show performance drops. Latent analysis - add reconstruction fidelity and t-SNE plots of contact vs non-contact clusters.

- [x] Run ablation: model without contact loss on test set
- [ ] Latent space clustering analysis
- [ ] Sim-to-real transfer experiment for Paper 2

## Experiments to add

Real comparison with [[TD-MPC2 comparison]] on gripper tasks, not just theory. If we cannot run their code, we need to at least implement their planning loop and show why the setup matters. Add a second gripper geometry (different finger stiffness) to show the model generalizes better than we claim. Push the dataset: can we get to 5k without cheating on train/test split? And actually, this is where [[Reviewer 2 post]] thinking helps - harsh feedback often points at real gaps. They will be right about generalization. Do not get defensive. #research #idea

- [ ] Implement TD-MPC2 baseline planning on gripper
- [ ] Collect data on second gripper
- [ ] Honest generalization experiment
