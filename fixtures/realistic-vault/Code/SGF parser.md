---
id: 95mwc1n2gh
tags:
  - code/python
---

## Idea

Spent Saturday morning hacking together a quick parser for my SGF files. The real problem: I play maybe 30-40 games a month on KGS and OGS, and I never review them properly. Want to extract the winrate swings from engine analysis and plot them - see where I'm blundering and whether it's pattern-specific. Ties into [[棋谱 SGF tool idea]] but less ambitious. Just need dates, results, and the curve.

Started with a basic Python script using sgflib. It works fine for most games.

```python
import sgflib

def parse_sgf(filepath):
    with open(filepath, 'r', encoding='utf-8') as f:
        sgf = sgflib.GameTree(f.read())
    
    root = sgf.root.properties
    black = root.get('PB', ['Unknown'])[0]
    white = root.get('PW', ['Unknown'])[0]
    result = root.get('RE', ['Unknown'])[0]
    
    moves = [(node, node.properties) for node in sgf.root.children]
    return moves, result
```

- [x] Parse basic metadata
- [x] Extract move sequence
- [ ] Hook up Leela analysis
- [ ] Plot winrate over time
- [ ] Filter by opening type

## Parsing

The library handles most cases cleanly. Can extract komi, handicap from root properties. Move parsing is straightforward - just iterate the tree nodes and pull coordinates.

Performance is fine even with 500+ games. Main challenge is matching files to engine analysis. KGS and OGS use different naming schemes, so I'm just batch-renaming everything by date and result.

## Bugs

Found one annoying bug: handicap stones are stored differently than regular moves. When HA (handicap) is set, the AB/AW properties in the root node place black stones, but they're not represented as actual moves. My loop was skipping them, so games on 4-stone handicap looked like black started mid-board.

- [ ] Fix handicap stone handling - need to prepend them as special move nodes before iterating the tree

Also need to handle variations properly. Some of my SGF files have multiple branches (comments where I played alternative moves). For now just taking the main line, but should recursively handle all branches eventually.
