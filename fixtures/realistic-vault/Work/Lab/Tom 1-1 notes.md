---
id: 5epyze3r8y
tags:
  - work/teaching
  - work/admin
---

# Tom 1-1 notes

## Latest meeting

Tom's ablations on the latent dynamics model are running but slower than expected. The VAE reconstruction loss plateaued around epoch 40 and he's uncertain whether to keep training or adjust hyperparameters. We talked through the trade-offs - more epochs might help but he's already burned a week waiting. Decided to cap at 100 and move on; can always revisit. He also needs to stop fiddling with the architecture and actually write the related work section. He keeps saying he'll do it "next week" but then gets distracted by implementation details.

Reminded him that [[Tom thesis chapter plan]] has targets for first drafts and we're already behind on the background chapter. He looked a bit sheepish about this. Also discussed how to structure his related work - he needs to cover recent work on world models (Dreamer, PlaNet, Latent World Models) and then the gripper-specific stuff separately so the argument is clear. He understands the concepts but struggles with the writing part.

- [x] Review latest VAE training curves
- [ ] Tom to write related work section (aim for 3000 words by next meeting)

We also talked about his code - he showed me a bug in the batch preprocessing that he'd spent ages debugging. I was tempted to just fix it for him but stopped myself. Made him walk me through his reasoning instead. I think I need to be more careful about [[Supervising Tom]]: asking questions rather than jumping in. It's slower but probably better long-term.

## Agreed actions

- [ ] Tom writes related work by 15th
- [ ] Finalize hyperparameters for latent dynamics, stop training at 100 epochs
- [ ] Next meeting: discuss early draft of related work section and plan method chapter writing schedule
- [x] Clarify thesis structure timeline with him (done verbally)

## Open questions

Does he actually understand why the reconstruction loss is plateauing or is he just accepting it? Should check this more carefully next time rather than assuming.

Should we pair him with Wei for implementation discussions? Wei's stronger on the engineering side and might help.
