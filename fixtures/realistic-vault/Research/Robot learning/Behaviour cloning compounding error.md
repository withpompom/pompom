## The problem

Behaviour cloning looks deceptively simple until you run it on hardware. The agent learns a policy from demonstrations, but even tiny action errors (a few mm on the gripper, small angle mistakes) push the state into regions the policy never saw during training. From there it compounds. Each subsequent action is now conditioned on an out-of-distribution state, which produces worse actions, which drift further. By horizon $H$, the compounding error is roughly quadratic.

The formal bound is something like $O(H^2 \epsilon)$ where $\epsilon$ is the per-step error. Tom's peg-insertion rollouts showed this clearly: successful inserts within the first 15 steps, then a sharp cliff. By step 40-50 the gripper was usually off the board entirely, occasionally jamming into the side rail. The policy had never learned recovery.

## Intuition I keep forgetting

The demonstrations are a narrow corridor through state space. Behaviour cloning only memorises points inside that corridor. The moment you deviate, you're in a desert where the policy has no experience. And since errors accumulate, you will deviate. It's not that the policy is bad; it's that the distribution of states it sees during training is fundamentally different from rollout.

This is why [[DAgger]] works in principle (bring in an expert to relabel whenever you're off-distribution) but is impractical on the real arm. You'd need someone hovering over the robot constantly.

## What helps

Longer action horizons help. [[ACT action chunking#Compared with diffusion policy]] uses 100-step chunks with temporal ensembling: instead of committing to one action, you average predictions across a window, which dampens small errors. The theory is that temporal smoothness reduces the chance of large deviations accumulating.

Learning a world model instead is another direction, [[Imitation vs prediction]] compares the two approaches. If you learn to predict the next state rather than the next action, you're not directly cloning behaviour, but you can still use expert data as supervision. Errors don't compound the same way because you're not relying on an increasingly unreliable policy.

For now: Tom should try longer action chunks on the peg task. And consider data augmentation around the insertion point itself.

#research/robot-learning
