## Install

Grabbed the latest binary from the KataGo releases page - v1.14.1 worked fine on the MacBook. Unzipped to `/opt/katago/`. Also downloaded the 20-block neural net weights (the smaller one, since I'm just doing local analysis, not serious training).

The [[KataGo]] engine is solid for reviewing my own games. Plan is to pipe output through [[SGF parser]] once that's working properly - it already handles the winrate swings, just needs debugging on handicap stone positions.

- [x] Download binary and weights
- [ ] Test GTP connection
- [ ] Integrate with SGF parser for batch analysis

#code #code/tools

## Config

Set up a basic `analysis.cfg`:

```ini
# analysis.cfg
numSearchThreads = 4
maxVisits = 10000
maxPlayouts = 10000
nnCacheSizePowerOfTwo = 18
```

Capped visits at 10k because I don't need perfect play for most review work - faster turnaround, laptop stays reasonable. For the softer gripper code, I was considering something similar: don't optimize beyond diminishing returns. Same principle.

Updated `gtp.cfg` to use this config by default. Also set `analyzeTurns = true` for ownership and territory stats.

## GTP quick test

Firing it up locally:

```bash
./katago gtp -config analysis.cfg
```

Then tested basic commands:

```
gtp> boardsize 19
gtp> komi 7.5
gtp> play B Q4
gtp> analyze B 10
```

Output gives me winrate, top moves, all the info I need. Connection is clean. Now ready to feed in game records - particularly interested in reviewing [[Game review vs Daniel]], that move 94 still bothers me. Lost a completely won position being slack.

- [x] Start GTP server
- [x] Test basic commands
- [ ] Parse full SGF into batch analysis

The workflow is almost there. Once [[SGF parser]] stops crashing on the handicap setup, can automate the review pipeline properly.
