---
id: 46kjcs15z4
tags:
  - work/meeting
  - work/funding
date: 2026-04-08
attendees: [Dr Okafor, Marta, Qiao]
---

Met with Okafor and Marta this afternoon to go through the funding review. It's in five weeks and I'm already tense about it. The panel wants to see progress on the world models work and justification for the gripper budget.

## Goals for the review

Keep the grant alive for another two years. We're mid-way through year one and need to show:
- solid results on the learned models for object manipulation (we have this, Priya's ablation study looks good)
- realistic timeline and budget for the gripper prototype to completion
- clear connection between the two workstreams so the gripper doesn't read as random

Okafor wants to emphasize the pipeline: better world models allow us to train manipulation policies more sample-efficiently, and the gripper is the testbed for real-world deployment. It's true, but we need to land it clearly because right now it does feel a bit disconnected.

## Budget

This is where it gets messy. Marta brought the full equipment breakdown and we're about 18% over on the gripper hardware. The pneumatic valve setup and sensor integration cost more than budgeted last year, and we didn't anticipate the custom silicone mould costs.

| Item | Budgeted | Actual | Variance |
|---|---|---|---|
| Pneumatic system | £3,200 | £3,950 | +£750 |
| Sensors (pressure, position) | £2,100 | £2,680 | +£580 |
| Silicone and moulding | £1,800 | £2,290 | +£490 |
| Frame and electronics | £2,400 | £2,400 | ,  |
| **Total gripper** | **£9,500** | **£11,320** | **+£1,820** |

Marta suggested we reframe it as "learning from year one prototyping" rather than admitting we miscalculated. I hate that language but she's right that panelists are used to it. The key is showing we've learned enough to estimate year two accurately. From the [[2026-03-20 Gripper sync|gripper sync]] we settled the finger design (three-finger, pneumatic, 80 kPa limit) so hardware scope should be stable now.

> [!warning]
> Do NOT mention the initial sensor failures from February. Okafor was clear: it's resolved and not relevant to the review narrative.

Marta will prepare a revised equipment schedule for year two showing why costs should be lower (no more prototyping iterations, just manufacturing and integration).

- [x] Provide Marta with equipment specs for year two
- [ ] Check year-two power consumption estimates for the valve system
- [ ] Review Marta's revised budget narrative before the presentation

## Slide plan

We settled on this order (18 slides total):

1. Title slide
2-3. Project context and objectives
4-7. World models results (Priya's data, loss curves, comparison to baseline)
8-9. Gripper design and rationale (the 80 kPa decision, finger geometry)
10-11. Gripper prototype status with photos
12. Timeline to completion (this is where we need to be conservative)
13. Year one budget review and lessons learned
14. Year two budget (with Marta's revised narrative)
15-16. Risk mitigation and contingency
17. Future impact and publications
18. Summary and next steps

Okafor wants slides 4-7 to be "showstopping" ,  he used that word, which made me cringe a bit, but he means the world models work is genuinely novel and we should own that. Tom and Wei can help polish those slides since they've been running most of the experiments.

The gripper section (8-11) needs to avoid looking like a side project. Okafor suggested framing it as "closed-loop learning under real-world constraints" rather than just "we built a gripper." Better. We'll include a schematic showing how the gripper feeds data back into the world model training loop.

- [ ] Draft slides 8-11 with diagram of the closed-loop pipeline
- [ ] Get high-res photos of the gripper (current prototype, clean setup)
- [ ] Ask Priya for final figure for slide 5 (validation loss on held-out test set)

## Risks

The big one: the panel asks why the gripper is taking so long and costs so much if it's not the main contribution. We need a story ready.

Another: they'll ask about commercialization or industry relevance. Okafor thinks they want to hear about soft manipulation for delicate tasks (agriculture, healthcare, etc.), not just robotics for its own sake.

Also, the timeline risk. We promised gripper handling demo by end of year two. It's ambitious. If they push, we might have to slip it to early year three, but that looks bad.

See [[2026-05-14 Funding review]] for what actually happens.

## Actions

- [ ] Rewrite the gripper section narrative (closed-loop framing, not side project)
- [ ] Source better photos of the prototype; current ones are from February
- [x] Confirm Okafor's three key messages (world models work + gripper testbed + sample efficiency)
- [ ] Practice the presentation at least once with the team
- [ ] Prepare backup slides on sensor alternatives in case they ask about failure modes
- [ ] Send draft slides to Okafor by April 20th for feedback

Marta will handle all budget graphics. Okafor will do the opening and closing. I'm doing most of the gripper and methodology sections. We'll rehearse as a team the week before.

I'm worried about this, but Okafor seems calm and Priya's results really are solid. Just need to land the narrative properly.
