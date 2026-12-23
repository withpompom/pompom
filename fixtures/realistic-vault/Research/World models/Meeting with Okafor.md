---
project: World model paper
---

# Meeting with Okafor

## What she said

Okafor pushed back on the scope. Said three claims is too much, we need one clean message. The video quality results are nice but not central - drop them. He's right, I know he is.

Real robot numbers are what matter. End of next month, ideally. No more hedging with simulation. He asked about the soft gripper contact dynamics - whether we can actually measure it cleanly on hardware.

> "Give me one thing you can defend. Everything else is detail."

He also said the [[Paper 2 outline]] is ambitious but we can make it work if we tighten it. Suggested focusing the auxiliary loss on the contact model only.

## Decisions

- Cut to a single claim about contact-aware prediction improving planning success
- Drop the video quality analysis from [[scope 太大]] - too much territory
- Prioritise real gripper experiments over additional simulation runs
- Focus [[Paper 2 outline]] on latent models with contact auxiliary loss, no multi-task bloat

## Action items

- [ ] Reorganise paper outline to lead with one claim
- [ ] Check with Priya on the contact sensor calibration for next week's gripper tests
- [ ] Plan real robot schedule to hit end-of-month deadline - talk to Wei about availability
- [x] Email Okafor confirmation of what we're cutting
- [ ] Run preliminary contact loss experiments on simulation data (by Friday)

Need to be ruthless about scope. The [[Dr Okafor meeting]] notes said it clearly - one strong result beats three weak ones. Also means finishing the actual robot work instead of endless tweaking. Tom can focus the PhD on this too. #research
