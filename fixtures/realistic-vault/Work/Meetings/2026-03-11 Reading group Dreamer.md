---
tags:
  - work/meeting
  - work/reading
date: 2026-03-11
attendees: [Priya, Tom, Wei, Qiao]
---

## Paper

Priya walked us through Dreamer (Schaal et al.) and the various follow-ups, mostly focusing on the world model side, the VAE-like learning of latent dynamics. The key idea is learning $p(s_{t+1} | s_t, a_t)$ in a learned latent space, then planning in that space rather than pixels. Standard stuff by now but the implementation details matter.

The model trains with a KL balancing term: $\mathcal{L} = \mathcal{L}_{\text{recon}} + \beta \cdot \text{KL}(q(s|x) \| p(s))$. Gets messy with the posterior collapse problem, which Dreamer tries to address with free bits or scaling the KL differently.

## Discussion

Lengthy back-and-forth about whether the KL weight actually changes things for robot manipulation. Priya's position: for visual control tasks the balance is critical, too high and the latent space becomes too stochastic, the dynamics learned are useless. Too low and you're back to encoding pixels.

Tom argued the other way: he's been getting decent results on the soft gripper tasks with a fairly naive $\beta = 1$ and the model still learns sensible behavior. Wei noted the difference between visual navigation and contact-rich manipulation. Dr Okafor stayed neutral, just kept asking what the actual performance deltas were (no one had numbers).

I wasn't convinced by either side, honestly. The problem is we're doing manipulation where the visual part is less of the story, proprioceptive feedback, force feedback, the dynamics are more constrained. Dreamer assumes vision dominates. Maybe that's why the KL weight feels less critical in our setting.

## My take

Need to run proper ablations. Not just "does the model train" but actual task success rates across gripper aperture, pick-and-place, soft object handling. The KL term might matter more for generalization than for fitting the training data.

Also: this is why [[2026-04-22 Reading group JEPA]] felt more relevant to what we do. Less commitment to reconstructing pixels, more focus on learning what matters for control.
