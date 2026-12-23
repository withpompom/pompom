---
id: 6h6yctf159
---

## Talk outline

Intro: motivation for learned models in manipulation - why we care about sample efficiency and generalization. Quick mention of our pipeline: collect data with Franka, train on latent dynamics, do planning in learned space. Keep it punchy.

Slide 1-2: World model basics. Show architecture: encoder-decoder, $z_t \sim q(z_t | x_t)$, transition model $p(z_{t+1} | z_t, a_t)$, then reconstruction. Maybe one equation:

$$\mathcal{L} = \mathbb{E}_{q(z_t|x_t)}[\|x_t - \mu_\theta(z_t)\|^2] + \beta \text{KL}(q(z_t|x_t) \| p(z_t))$$

Mention that we're doing this jointly with manipulation. This is where it differs from pure vision stuff.

Slide 3-4: The soft gripper project. Show the gripper, show some grasps. Emphasise that learning the gripper dynamics is hard - compliance makes it nonlinear. This is motivating our latent model approach.

Slide 5-6: Long-horizon planning. This is the meat. Show rollout predictions vs ground truth. Discuss [[Why does rollout drift]]. Keep it honest - we still drift around 12 steps, but we're working on it. Mention the posterior-prior mismatch issue.

Slide 7: Results on pick-and-place with the gripper. Real robot, two objects, trained model generalizes okay to unseen poses.

Slide 8-9: Failure modes and next steps. Gripper pose tracking is still an issue. Need better state representation. Maybe auxiliary losses for proprioception. Open questions about whether we need explicit object tracking.

Slide 10: Closing. Make it clear this is early stage. We're learning, iterating. Thanks to Priya, Tom, Dr Okafor.

Finish with one nice video clip of successful grasp if we have it. Otherwise skip.

- [x] Get slides from Tom
- [ ] Run through timing on Friday
- [ ] Check HDMI cable works with lab projector

## Timing

Intro and motivation: 1.5 min
Architecture slides: 2 min
Gripper project: 1.5 min
Long-horizon planning and drift discussion: 4 min (this needs air time)
Results: 2 min
Failure modes and next steps: 1 min
Closing: 0.5 min

Total: 12 minutes, leaving ~1-2 min buffer if I go over on planning section. Practice run will tell.

## Questions I expect

*Why does your model drift on long rollouts?* This is the obvious one. See [[Why does rollout drift]] - basically three things: compounding errors in the latent space, the model doesn't learn $p(z_t)$ well enough so posterior and prior diverge, and the gripper's configuration is under-represented. I should have a slide ready that I can pull up mid-Q&A.

*Why not use a deterministic model?* Fair point. Deterministic is faster. We chose stochastic because we want to capture the gripper's inherent variability. Deterministic might actually be better. Honest answer.

*Have you tried [other method]?* Almost certainly. Be ready to say we have or we haven't but here's why. Don't get defensive.

*Can it do longer tasks?* Not yet. That's the point. It's the limitation. Say so.

*How much data?* Should have this figure ready. I think it's around 200-300 demonstrations right now. Not huge. That's actually a strength if we can claim sample efficiency.

## Travel logistics

**Dates:** CoRL is November 8-12 in Kyoto. We're flying out November 7, back November 12 evening.

![[kyoto-map.png]]

**Who's going:** Me, Priya, Tom. Dr Okafor can't make it unfortunately.

**Flights and accommodation:** Check [[Conference travel budget]] - the lab covers registration and flights, but any extra hotel nights and meals beyond the official program are on me. Already factoring in ~£380 of my own money for this trip. Not ideal but expected.

- [x] Book flights (Virgin, 07 Nov morning from Gatwick)
- [ ] Book accommodation (Hyatt Centric Kawaramachi, 3 nights, checking if lab covers all or just one)
- [ ] Confirm Priya and Tom's flights and hotels - need to coordinate pickups
- [ ] Check train from Kansai airport to Kyoto (Haruka Limited Express)

**What to pack:** See [[ICRA packing list]] for reference, similar items needed. Slides on USB-C drive for safety (two copies). Laptop charger definitely. The projector at the venue should handle HDMI but bringing a USB-C adapter just in case. Business cards in English only. No poster this time, just oral. Comfortable shoes for walking around Kyoto.

- [ ] Get spare batteries for camera (planning to shoot the venue)
- [ ] Check weather forecast for Kyoto mid-November (light jacket)
- [ ] Print backup of slides in case laptop fails

**Contacts:** Priya is handling most logistics with the conference. Tom's never been to a conference abroad before, so worth checking in on visas and travel insurance. Jess is actually going too (different conference at same time) so might meet up one evening.

**Notes:** Don't forget to call parents before leaving, they'll want to know the itinerary. Also need to tell Sam I'm away - he's been trying to practice Mandarin with me and will lose out on a week of conversation practice.

#travel #travel/conference
