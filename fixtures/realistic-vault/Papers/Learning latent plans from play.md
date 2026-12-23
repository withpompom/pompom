---
id: z7fe189fzh
authors: Lynch et al.
year: 2019
venue: CoRL
read: 2023-10-25
---

# Learning latent plans from play

## Idea

Play-LMP distills uncurated teleoperated play into a latent plan space. The idea: instead of learning directly from pixels or joint states, first learn a VAE over trajectory snippets to get a compressed plan representation, then train a policy to predict these plans from observations. The play data is messy, lots of redundant exploration, failed grasps, repeated motions, but that's okay. The VAE bottleneck forces the model to extract what actually matters for solving tasks.

Reminds me of [[Implicit BC#Summary]] in that you're not doing straight behaviour cloning; you're learning a better representation first. Though they go different directions with it.

## Why play data

This actually suits what we need for the gripper. The whole point of play data is that it's cheap to collect: just let someone teleop the thing for an hour, record everything, done. No careful task design, no resetting to canonical start states. That scales way better than curated demonstrations, especially for a new gripper where we don't yet know what the natural failure modes are.

Also relates to [[Open X-Embodiment#Summary]], if we're going to contribute gripper trajectories to a pooled dataset eventually, starting with raw play logs makes more sense than hand-curated stuff. The more diverse the better.

## My takeaway

Worth trying on the soft gripper. We've already got the teleoperation interface from initial experiments. Next step: run a longer play session, log everything including [[Soft gripper data idea]] (proprioceptive signals from the pressure sensors and vision of finger deformation), then fit a VAE-based latent plan space. See if downstream policies can learn faster from the discovered plans than from raw observations.

Practical question: how much play data do you actually need? Paper uses maybe 50 hours. We'd need to budget time for that, but it's not unreasonable.

#paper #research/robot-learning
