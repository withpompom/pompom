---
id: bpjhaavx4a
tags:
  - paper
authors: David J. Wu
year: 2019
venue: arXiv
read: 2024-02-04
---

# KataGo

## Why I read this

Been playing badly lately - stalled around 6d on OGS. Kept seeing KataGo analysis in streams and forum posts, and people saying it's cheaper than [[AlphaZero]] to train, which seemed impossible. The arXiv paper from the KataGo team was dense but the core tricks are clever and worth understanding. Also wanted to know if I should switch from Leela Zero for reviewing my own games.

Read it mostly to understand the efficiency gains. Self-play RL is expensive - I knew that from lab work on robot learning, same principles apply. The paper actually reminded me why [[AlphaGo Zero 读后]] moved me so much; there's something about pure self-play that feels right, bootstrapping from nothing. But AlphaZero costs millions. KataGo got comparable strength for maybe 1% of the compute budget.

## Training tricks

Three main things separated KataGo from [[AlphaZero]]:

| Trick | Effect | Why it matters |
|-------|--------|---|
| Playout cap randomisation | Less fixed compute per move | Model can improve without assuming fixed MCTS budget |
| Auxiliary targets (ownership, territory) | Board evaluation auxiliary losses | Faster convergence, better signal for policy and value |
| Global average pooling | Simpler head architecture | Reduces overfitting, cuts parameters |

The playout cap randomisation is the cleverest one. [[AlphaZero]] assumes a fixed number of playouts per position - it trains and plays with the same budget. KataGo randomises the number of visits to each position during self-play (within a range), so the network learns to work at variable computational budgets. This is actually more realistic and flexible. When you're playing a real game and sometimes have five seconds, sometimes fifty, you need that robustness.

Auxiliary targets: instead of just predicting move probability (policy) and win probability (value), they added ownership maps and territory estimates. The model learns to predict which stones will end up captured, which regions belong to which player. This gives the training signal much richer information - the model can't fake understanding if it has to commit to ownership. In our world model work, we've found auxiliary objectives like this are crucial; predicting multiple things forces the learned representation to actually understand the structure, not just memorize patterns.

Global average pooling instead of spatial pooling layers: less capacity in the head means less overfitting on the specific positions in the training set. Simple but effective. They also made the board representation flatter in some ways.

> [!note]
> The paper calls this "reducing inductive bias" but it's really about avoiding the assumption that position features matter equally everywhere on the board. Go's geometry breaks that anyway.

## Auxiliary targets

This bit fascinated me because it connects to what we're doing with [[MuZero]]-style learning for manipulation. MuZero learns to predict only what's needed for planning - reward, value, policy - not the full next state. KataGo adds more targets than [[AlphaZero]] (ownership, territory prediction) because Go has clearer intermediate semantics than chess.

The ownership prediction is basically "what's the probability this stone ends up captured?" It's not just auxiliary loss padding; it's teaching the network to build a model of influence and threat, which are real concepts in Go. I don't think the original AlphaZero paper emphasized this enough. When I reviewed my games with Leela Zero, sometimes the evaluations felt mystical - a move gets +0.3 but you can't see why. With KataGo's ownership overlays, you see the spatial reasoning.

They report the auxiliary targets made training about 30% faster to convergence. That's meaningful at scale.

## Using KataGo to review my games

Set up [[KataGo setup]] last month. The ownership maps actually changed how I review. After a game I parse it with my SGF tool and feed it to KataGo running locally - 100k visits per position, takes a while but gives clean analysis.

What's different from Leela: I can see not just "this move loses 0.15" but where the game control actually shifted. Ownership shows me which player's influence is stronger in each region. My last game against 小雨, I played a loose move that looked locally OK, but the ownership map showed I was already behind in the center fight - I needed to be sharper three moves ago.

Also using it to study professional games. Strong players (pros, top amateurs) play moves that KataGo sometimes ranks lower than moves that *should* be objectively better, according to 100k visits. But often there's a positional reason - influence, ko threats, long-term structure. The auxiliary targets help me *see* why a "worse" move was actually right.

Half marathon training has been interfering with 围棋 lately, but reviewing this way is faster than loading Leela and thinking manually. I'm still only 6d but at least I understand *why* I'm losing rather than just seeing a number.

## Lessons for world models

This connects back to the robot work. We're learning models of gripper dynamics and object physics. Right now we predict next frame (pixels or state vector). That's expensive - lots of irrelevant details. The KataGo paper suggests: what if we add auxiliary targets? Predict object segmentation, contact points, grasp stability as auxiliary losses.

Or the randomised compute budget idea - train the model so it works with varying amounts of planning (different tree depths, different number of rollouts). That's closer to real deployment where compute varies.

Also: go back and read [[AlphaZero]] more carefully about why they *didn't* use auxiliary targets. Worth understanding that design choice.

The efficiency gains in KataGo are coming from better inductive biases (knowing Go is played on a board) plus auxiliary supervision (knowing what to predict). Both feel relevant to world models that need to generalize at test time without retraining.
