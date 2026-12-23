---
id: bsy77nc5zs
tags:
  - research
  - idea
---

# 给 Dr Okafor 讲 world model

## One-minute pitch

告诉他: we're training a latent world model on robot manipulation video to predict future states and use it for planning grasps. 不是要 replace the policy，而是 learned prior for planning - think of it like Dreamer but tailored for contact-rich tasks. The core claim: predicting deformation dynamics (especially soft contact) lets us plan grasps for fragile objects that naive policies fail on.

说的时候要 emphasize: this is concrete and testable. 我们已经有 sim data showing that rollout-based planning beats random grasping on fragile objects in simulation. Next: real robot validation by end of month.

Keep it to one sentence: "Learn the physics of soft contact through a world model, use it to plan grasps of things that break easily."

## 他可能会问的

**"Why not just learn end-to-end?"** - Because end-to-end needs huge amounts of real-world data and doesn't generalize to new object shapes. World model gives us a reusable model of dynamics that transfers better. 他可能会说这个论点很老了，so I need to lead with the soft gripper angle - that's the fresh part.

**"Why Dreamer specifically?"** - 好问题。Dreamer 用 RSSM 和 imagination rollouts，这对 visual RL 很棒，but it struggles with contact forces - see [[Dreamer notes (Robot learning)]]. 我改了什么？加了 force prediction heads 和 tactile encoding。还是要说清楚这不是 Dreamer 的直接复用。

**"What's your one clean claim?"** - 他在 [[Meeting with Okafor]] 里说过要一个清晰的主张，不是三个。我的是：soft contact dynamics can be learned predictively, and planning with that model beats reactive grasping on fragile objects. That's it. 别搞杂了。

**"Do you have real robot numbers?"** - 没有，还。这是最大的风险。他会要 end of next month，所以我说 Friday 之前给他初步数据（sim + early real trials）。

**"How does this connect to funding?"** - [[Grant idea world model for soft grasp]] 已经成型了。Mention it lightly - UKRI or EPSRC angle，maybe 150k for two years. Two collaborators lined up mentally: soft robotics lab at Imperial, vision group at Edinburgh. 别现在就卖硬，只是说路线图清晰。

## Evidence I have

- [x] Simulation results: trained world model on 2000 synthetic manipulation trajectories (contact simulator from PyBullet). Planning with 100-step rollouts achieves 73% grasp success on held-out fragile objects vs 41% for behavioral cloning baseline.

- [x] Architecture working: RSSM encoder-decoder runs at 30 Hz on one V100，latent state size 256. 能生成 coherent predictions up to 50 steps before divergence.

- [x] Real gripper hardware: soft finger prototype prints done, silicone cured, control firmware ready. Only ran open-loop tests so far, not learned grasping yet.

- [ ] Real-world video data: maybe 300 trajectories collected (Tom 和 Wei 拍的), still labeling gripper state. Enough to do transfer learning from sim pretraining.

- [x] Literature grounding: read the Dreamer paper twice, 也看了 Hafner's PlaNet and MuZero. Know where our approach diverges. [[Dreamer notes (Robot learning)]] captures the key points.

## Evidence I lack

> [!warning]
> 没有实机规划结果。这是 Friday 之前必须补的。

- Real robot grasping with learned world model: zero data. 这是最大的风险。Okafor 会问"你真的能用这个规划吗？" 答案现在是"理论上可以，但我们还没试"。

- Comparison to other baselines: 只有 behavioral cloning。Need to compare against at least one more: maybe a simple Dreamer run (unmodified), or a MPC baseline with analytical contact models.

- Ablation on tactile encoding: 加了 force sensor input，但还没隔离掉它的贡献。Could be the model is just memorizing forces，not learning dynamics。

- Long-horizon generalization: all tested in sim. Does it work on object shapes not in training set? Sizes? Materials? No data yet.

- [[世界模型 vs policy]] - 还在想要不要把 world model 当 planning auxiliary 还是 replace policy。倾向于前者，但没测过两个假设。需要告诉 Okafor 我已经想清楚这个抉择了。

## Friday 之前要做

- [ ] Get one real grasp trial working end-to-end: collect video, run it through learned model，get a plan，send it to gripper. 不用成功，只要 pipeline 清楚。

- [x] Write up sim results cleanly in a one-page summary (Okafor 说要一个清晰的主张，所以 clean narrative)。

- [ ] Run Dreamer baseline on same sim data，get the comparison number。2-3 hours on the GPU.

- [ ] Make a 3-min video showing: world model predictions vs ground truth for a novel grasp sequence. Visual evidence beats words.

- [x] Prepare slides: one for the pitch, one for architecture diagram, one for sim results, one for roadmap (real robot → soft object dataset → grant).

- [ ] 给 Priya 和 Tom review 一遍，make sure they see no obvious holes in the argument before I talk to Okafor.

主要心态：he's not going to say no. 他会要一个 clean story 和 real data by month-end。Give him that and he'll support it. 别 over-promise，but do promise the real robot thing.
