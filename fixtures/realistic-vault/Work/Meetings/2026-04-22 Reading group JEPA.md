---
id: bbtbtscwng
date: 2026-04-22
attendees: [Wei, Priya, Tom, Qiao]
---

Wei presented first time today, bit nervous but solid. The paper is LeCun's JEPA framework - Joint Embedding Predictive Architecture. Main idea: learn representations where you predict the representation of future frames, not pixels. Avoids the blur problem that plagues pixel-space prediction. We've had similar discussions before, [[2026-03-11 Reading group Dreamer#My take]], but this is cleaner conceptually.

#work/meeting #work/reading

## Paper

The loss is something like $\mathcal{L} = \|z_t - \hat{z}_{t+1}\|^2$ where $z$ is the learned embedding and $\hat{z}_{t+1}$ is predicted. No variance collapse issue if you add a stop-gradient on the target. Makes sense why this matters - you don't want the predictor to just shrink everything to zero. Wei explained this well.

## Wei's slides

清晰、图不错. He walked through the architecture cleanly: encoder, predictor network in latent space, and the crucial exponential moving average on the target encoder. Showed some robot manipulation results, not mind-blowing but decent. Tom asked whether the representations actually capture the structure needed for control or just some arbitrary compressed view. Fair question.

One thing Wei didn't address: how does this compare to learning dynamics in a latent space explicitly? We did that reading group already, [[2026-06-10 Reading group latent dynamics]], and I was skeptical about compounding error. JEPA sidesteps it by only predicting one step ahead but doesn't really solve long-horizon planning.

## Open questions

> If you predict in latent space, are you actually avoiding blur or just hiding it?

That's the crux. Priya argued: the model could learn a compressed representation where details don't matter, so you're not really predicting better, just in a space where mistakes are less visible. I think she's partly right. But if the representation is learned end-to-end for control, maybe it naturally learns what's predictable and what matters.

Also: how does this scale with action conditioning? The paper mostly does unsupervised prediction. Useful for robot learning or just representation learning? Need to read the experiments more carefully.
