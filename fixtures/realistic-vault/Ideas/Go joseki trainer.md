## Why

Keep forgetting the follow-ups in high approach and knight's move enclosures. It's embarrassing when I play 小雨 and just... blank. The thing is, I'm not sure memorising helps at all, the real skill is probably reading and shape sense, and I'd be better off studying pro games. But also, there's something satisfying about knowing you're playing the solid line, especially in blitz. And [[围棋与规划|围棋与]] strategy overlaps with how I think about planning, early moves constrain options. So maybe there's something here worth drilling.

## Data format

Simple JSON array of sequences. Each one needs: the approach (side, coordinates), the board state as a comment or small ASCII diagram, the sequence up to the key choice point, then the variations I actually need to remember. Include why each matters, territory, forcing moves, where I go wrong.

```json
[
  {
    "id": "high_approach_3_3",
    "approach": "high approach to 3-3",
    "key_choice": "move 5",
    "mainline": ["W c3", "B d4", "W d2", "B c5"],
    "notes": "Stop here. Most common: W c4 or W e3. I always play e3 and lose."
  }
]
```

Keep it minimal. Don't need the full board state, just the sequence and the comment. Pair with [[Enclosure joseki cheat sheet|enclosure joseki cheat sheet]] as a reference.

## Scope for a weekend

Build the data for maybe 6-8 positions: the high approach variants and the knight's move at corners I actually see. Write a small script that shows a position, waits for input (just the move name), and spaced-rep scheduling with three intervals: mess up = 1 day, okay = 3 days, solid = 10 days. Nothing fancy. Probably won't get past this first weekend, but even just collecting the data will force me to actually look these up properly instead of guessing.

Maybe it's pointless. Maybe I should just replay 吴清源's games instead. But at least I'll finish something. #idea #idea/side-project
