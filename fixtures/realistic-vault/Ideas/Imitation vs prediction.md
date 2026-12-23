---
id: 72bkw7mh3f
---

## Framing

Been thinking a lot about the frame we use for the soft gripper work. The canonical split is: behaviour cloning (BC) learns a policy $\pi(a | o)$ that mimics demonstrations, while learning a world model (or really a transition model) learns $p(s_{t+1} | s_t, a_t)$ and then you plan or do MPC on top of it. But this framing obscures something. BC is also learning to predict, it's just predicting actions conditioned on observations, collapsing the entire history of how we got here into a single output. The model approach spreads that prediction work across time.

What keeps nagging me: both are fundamentally about prediction. The difference is *what* we predict and *when* we evaluate it. That's not trivial, but it's not as clean as "imitation vs planning" either.

## Where imitation wins

BC is bulletproof for things that are stable and deterministic. You watch a human, you learn their reflexes. Tom's been pushing this for the gripper because humans have tactile feedback we can't easily instrument, we'd have to guess at the state anyway. If you're learning to pick up objects of wildly varying shape and compliance, BC sidesteps the whole problem of *what state variables matter*. You just say: given what the camera sees, do what humans did.

It's also fast to evaluate. One forward pass, one action. No rollout, no planning horizon, no compounding error. For a physical system with 50ms control loops, that's not nothing.

And BC learns a kind of implicit model of the task through the policy itself. The policy *contains* information about what leads to success. You don't need to unpack it, write it down, verify it. It just works.

> [!note]
> The real limitation of BC only becomes obvious when you need to:
> - Generalize to states the demonstrations don't cover (e.g. a gripper failure mode)
> - Compose behaviours (pick, then place, then retract)
> - Improve beyond human performance

## Where prediction wins

A learned world model, a real one, not just a latent dynamics model, lets you ask counterfactual questions. "What if I do this different action?" "What if the object was slightly rotated?" You can simulate forward, see the consequences, pick the best action. You're not trapped by what humans happened to demonstrate.

More importantly, you can *debug* it. If the model says "the cloth will tear if you pull at angle 15 degrees," you can inspect that, test it, maybe it's right and you've learned something, or maybe it's a systematic bias and you can fix it. With BC, the policy is a black box that works or doesn't.

The model also compresses the learning problem differently. Instead of learning $|\mathcal{A}|$ different outputs for every possible observation, you learn one transition function. That's fewer parameters, better generalization in principle.

But, and this is in [[Why do my rollouts drift]], the model approach introduces a new failure mode: open-loop planning becomes unreliable past a short horizon. Priya and I have been chasing this. The errors compound. At some point the latent trajectory drifts into a regime the training data never covered, and the model's predictions become useless. Or worse, confidently wrong.

## A formal sketch

Let's say we have trajectories $\tau = (o_0, a_0, o_1, a_1, \ldots, o_T, a_T)$ from demonstrations.

Behaviour cloning minimizes:
$$\mathcal{L}_{\text{BC}} = \mathbb{E}_{t} \left[ \ell_{\text{action}}(a_t, \hat{a}_t(o_t)) \right]$$

where $\hat{a}_t$ is the learned policy and $\ell_{\text{action}}$ is usually $L^2$ or cross-entropy.

A predictive approach minimizes:
$$\mathcal{L}_{\text{pred}} = \mathbb{E}_{t} \left[ \ell_{\text{state}}(o_{t+1}, \hat{o}_{t+1}(o_t, a_t)) \right]$$

Then you plan by MPC or search: $a_t^* = \arg\max_{a_t, \ldots, a_{t+H}} R(o_t, a_t, \ldots, a_{t+H})$ using the model to predict forward.

The thing neither formulation captures: BC's loss is evaluated on the *marginal* distribution of observations (what humans actually encounter), while the model's loss is on *all* transitions, including ones that don't occur in good behaviour. So the model can be penalized heavily for correctly predicting rare, undesirable outcomes. #idea

## Open questions

- Does it matter that BC learns on-distribution and models learn off-distribution? I think yes, but how much?

- Can you build a hybrid that gets both properties? Learn a predictive model $p(s_{t+1}|s_t, a_t)$ but train it only on the marginal distribution of states that appear in successful demonstrations? That feels like cheating but maybe it's not.

- [[Blog draft - what a world model is not]] has me thinking about what I actually mean by "world model" vs "dynamics model", the prediction horizon and the structure of the predictions matter. But I still don't have a clean way to say this.

- For the gripper specifically: Priya thinks we should do BC for the first 5 steps (when open-loop is reliable) and then switch to MPC with the model. That's pragmatic but ugly. Is there a principled way to blend them?

Sam asked me last week why I can't just train BC and then fine-tune a model on the actions BC takes. Haven't thought that through yet, but it's clever.
