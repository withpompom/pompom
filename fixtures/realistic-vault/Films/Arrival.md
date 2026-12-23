---
tags:
  - films
year: 2016
rating: 4.5
---

# Arrival

## Heptapod writing vs 汉字

Rewatched it last night after rereading [[Story of Your Life]]. The film softens Chiang's story - more emotional, less rigorous - but those circular logograms keep nagging at me. They're supposed to encode meaning all at once, non-linearly, the way speakers supposedly perceive time.

But watching them, I kept thinking about 汉字. Not the same thing at all, obviously. Chinese characters are built from components, radical + phonetic, you still parse them left-to-right or top-to-bottom, but there's something about how meaning layers - 林 as trees, 森 as forest, the visual density containing multiples. Yet we still read them sequentially. The circularity in Heptapod feels like a visual gimmick next to the actual depth of how characters work.

The logograms do look like world model outputs though - dense, spatial, everything compressed into one representation. Which is kind of beautiful, actually. But also kind of meaningless if you can't unfold it into actions, sentences, next steps. Like watching a robot's learned latent space: it might be elegant in 512 dimensions, but you still need to decode it to do anything.

## Time and prediction

> "There's no way to know that."

That line stuck with me from the book. The film leans hard into the "knowing the future" interpretation, which is romantic but misses Chiang's point. I think the non-linear time thing is mostly a bad metaphor for what a world model actually does - it holds multiple possible futures, it predicts, it backtracks through time via loss gradients. It's not that time is circular; it's that prediction requires thinking backwards from outcomes.

Planning is the same. You imagine forward, then work backwards. The gripper project - we train models that predict state transitions, and in a way, the model "knows" what will happen before it happens, because the weights encode it. That's not precognition; that's just how learning works.

Probably overthinking this. But Chiang gets at something true about information and choice that the film's mysticism doesn't touch. Need to write to Jess about this - she'll say I'm being too literal.

See also: [[Robot films rant]], [[Ted Chiang 与 world models]]
