---
tags:
  - idea
  - writing
---

Keeps slipping my mind to write things down when a trial bombs, so by next week it's just a vague memory of "silicone was weird" or "pressure sensor went funny". Need to actually log it - dates, what failed, what changed, what to try next. This feeds into [[Gripper failure taxonomy]] anyway, which needs data beyond the 60 formal trials. Also thinking [[Negative results]] might be worth a paper eventually, so having this record means I won't lose the details of what didn't work.

## Why keep one

The soft gripper fails in different modes - slip, burst, creep, sensor drift. Most aren't catastrophic but they're informative. If I just remember "oh that one failed" I lose the specifics that would help Priya or Tom avoid the same dead end. Plus there's a psychological bit: writing down a failure feels like extracting the lesson from it, rather than just feeling frustrated and moving on.

## Entry format

Date, trial number if relevant, what I was trying, what went wrong, what I think caused it, what to change next time. One or two lines usually. If it's a material failure I note the batch and conditions. #idea: maybe include whether it's a design problem, material problem, or setup problem so I can cluster these later.

| Date | Issue | Hypothesis | Next step |
|------|-------|-----------|-----------|
| 2024-03-08 | Silicone never set | Catalyst ratio off or old batch | Weigh catalyst more carefully, check expiry |
| 2024-03-12 | Mold release failed, gripper tore on demold | Too aggressive with mold draft | Try PTFE powder instead of spray |
| 2024-03-19 | Actuator response 200ms instead of 80ms | Air trapped in channels | Vacuum de-gas before pour, longer settle time |

## Examples

The silicone one from March 8th is particularly annoying - spent two hours setting up the pour, waited overnight, came in to a substance that was still tacky. Catalyst was probably short. I have a similar log going for the casting in [[浇注失败记录]], which is mostly the same frustrations in Chinese, but it helps to vent about it separately sometimes. Also keeping [[Real robot failure log]] for when the actual arm misbehaves in deployment, which is a different kind of failure.
