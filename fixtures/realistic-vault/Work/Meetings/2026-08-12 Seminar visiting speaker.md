---
date: 2026-08-12
---

## Main claims

Dr. Karim's work on contact-rich manipulation is pushing toward what he called "tactile-first" planning rather than vision-first. The core argument: for tasks like in-hand reorientation or pushing through constrained spaces, you need tactile feedback in the loop from the start, not bolted on after. Makes sense given what we learned in the [[2026-06-19 Seminar tactile sensing|seminar tactile sensing]] about gel deformation rates.

He's skeptical of pure sim-to-real transfer for these tasks. Showed examples where their policies trained in MuJoCo completely failed on the real robot despite "good" contact models. The gap isn't just friction coefficients - it's contact geometry, stick-slip dynamics, material compressibility. Things we still don't model well.

One interesting point: they're using differentiable simulators to optimize contact parameters against real rollouts, rather than trying to identify them upfront. Slower but more robust.

## Quote worth keeping

> The simulation doesn't fail where you expect it to. It fails in the contact transitions - the micro-slips, the adhesion. That's where the robot learns to compensate and we have no idea what compensation it's doing.

Stuck with me because it's exactly the problem we might hit with the soft gripper. Soft materials have unpredictable contact behavior. Need to think about this early.

## Questions for lunch

Asked him over lunch: if you're optimizing sim parameters against real data, how do you avoid overfitting to your particular robot? Especially fingers with manufacturing variance. He said they're working on domain randomization over contact properties but sounded uncertain. Worth following up - could be relevant for our gripper rollout if we ever scale beyond the prototype.

Also mentioned our tactile sensor idea. He suggested trying it in the palm contact point first rather than fingertips - less noisy signal, better for learning. Worth testing.

#work/meeting
