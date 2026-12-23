Keeping track of what needs reading for the gripper project and the model learning direction. Okafor wants to discuss Thursday - need to have sorted the latent vs pixel framing by then.

## Latent dynamics

Most promising direction for what we're doing. The [[Dreamer notes (Robot learning)]] capture the core idea but need to go deeper. Have the latent dynamics reading list from last year - should dig back into PlaNet and Dreamer v3 properly. TD-MPC2 was interesting for the consistency loss but the contact dynamics still felt underspecified for soft manipulation. Genie looks relevant for the world model pretraining angle. Need to think harder about what latent dimensionality makes sense for gripper state - visual observation plus finger contact probably wants 64-128 dims but haven't tested this systematically.

- [x] Skim Dreamer v3 paper again
- [ ] Work through TD-MPC2 derivations
- [ ] Check if Genie has contact-aware variants

## Video prediction

Less directly applicable but useful for understanding the pixel prediction side of the trade-off. Keeping eye on video diffusion stuff (Omer Tal's work, Blattmann) but it's probably overkill for our setting. The VQ-VAE + transformer baseline is simpler to implement and might be enough for the gripper dataset we have. Most video prediction papers are trained on internet video though - not sure how they'd transfer to close-range gripper footage with repetitive motion. Probably need synthetic data or careful finetuning.

- [ ] Read Blattmann et al. on diffusion video models
- [ ] Check Omer Tal's latent video diffusion

## Next to read

- [ ] Dreamer v3 paper (focus on section 3, the world model architecture) - for Thursday
- [ ] One of the latent dynamics papers from the list (maybe PlaNet as foundation?) - for Thursday

Okafor will want to know: are we building a learned model or using something pretrained? Contact dynamics during grasp - how do we represent that in latent space? Need to have thought about this before he asks.

#research #research/robot-learning

See also: [[Latent dynamics reading list|latent dynamics reading list]]
