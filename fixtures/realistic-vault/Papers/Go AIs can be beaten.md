---
id: s10wyktp82
tags:
  - paper
  - paper/to-reread
authors: Wang et al.
year: 2023
venue: ICML
read: 2024-04-12
---

## The attack

Read the Gao et al. paper on adversarial policies for KataGo. The setup is elegant: they train a policy network to play moves that exploit weaknesses in KataGo's evaluation, using a cyclic-group symmetry trick. Basically, they abuse the fact that Go has rotational and reflectional symmetry - the board looks the same after certain transformations. By constructing positions that are symmetric but where KataGo's value estimates break down, they can force it into traps. KataGo plays well on standard positions, but feed it these carefully constructed adversarial boards and it blunders catastrophically. They get a superhuman Go engine to lose to a much weaker policy.

The attack itself isn't that deep - it's almost obvious in hindsight. But the implications are what got to me.

## Why it works

KataGo works brilliantly because of [[KataGo#Auxiliary targets]] and the other efficiency tricks that made self-play learning tractable. But all of that is predicated on learning from positions that arise naturally in play. The adversarial policies construct positions that would never occur - they exploit the edges of KataGo's learned representations.

There's a difference between "generalises well to the domain it trained on" and "robust to distributional shift". KataGo does the former. Feed it strange, symmetric adversarial constructions and the value network fails because nothing in its training distribution looked like that.

Compare this to [[AlphaZero]]: it at least had the benefit of explicit rules. KataGo and MuZero-style approaches are learning everything from scratch. When your world model is learned, not given, you're always vulnerable to positions outside your training distribution.

## Uncomfortable implication

This haunts me when I think about our gripper project. We're building learned world models for manipulation. We train on trajectories from real robot interactions - a distribution. The paper made me realise: we have no idea how our model will behave on something even slightly outside that distribution.

> "Robustness to adversarial examples is not robustness to the real world."

But what if the real world - a slightly different gripper, a different material, unexpected occlusion - is exactly that adversarial example? We test on held-out data from the same distribution and call it validation. That's not enough.

Need to think harder about this.
