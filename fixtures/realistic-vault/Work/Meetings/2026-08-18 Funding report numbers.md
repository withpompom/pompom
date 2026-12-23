---
id: xhdxh6zrkq
tags:
  - work/meeting
  - work/funding
date: 2026-08-18
attendees: [Qiao Lin, Dr Okafor, Marta]
---

# 2026-08-18 Funding report numbers

Went through the numbers with Marta and Okafor this afternoon. Spend is coming in 8% under budget overall, which is good in one sense but creates a reporting problem. Need to account for it properly or the panel will think we're not delivering.

## Budget table

Current position by line:

| Line item | Allocated | Spent | Remaining | Status |
|-----------|-----------|-------|-----------|--------|
| Salaries | £287,000 | £281,400 | £5,600 | On track |
| Equipment | £68,000 | £41,200 | £26,800 | **Under** |
| Consumables | £24,000 | £21,100 | £2,900 | Minor |
| Travel | £12,000 | £4,300 | £7,700 | **Under** |
| Other | £9,000 | £8,950 | £50 | Fine |
| **TOTAL** | **£400,000** | **£357,000** | **£43,050** | **8.2% under** |

The two problem lines are equipment and travel. Marta was defensive about it - equipment delays with the gripper fabrication (the custom actuators kept missing deadlines) and travel because I haven't been to conferences yet this year. Fair points but doesn't help the narrative.

## Discrepancies

Okafor wants to explain the underspend as deliberate project choices, not as us sitting on money. Which is partly true - we deprioritised the Cartesian impedance rig because the learned models are more interesting and cheaper. But the travel is just postponement.

The equipment gap comes down to the soft gripper timeline slipping. We allocated £26k for custom fabrication and testing, but the vendor had issues with the silicone curing process in their facility. We've only paid deposits so far. Most of that money will be spent in Q3 and Q4 when they deliver the units, so technically we're not underspent, we're just delayed. Marta said we need to show anticipated spend curves for the rest of the reporting period.

Travel is trickier. I was meant to go to ICRA in May (£1,800 budgeted) but the conference clashed with the soft gripper emergency response. Then IROS in October is still planned - that's about £2k. So maybe another £2-3k for workshops and visiting collaborators. That still leaves us short.

## Outputs to list

What we've actually delivered against the milestones from [[2026-05-20 1-1 what did the panel actually say]]:

- [x] Hardware baseline system operational (the UR5 with the standard gripper works)
- [x] Dataset of 200 manipulation trajectories (done, uploaded to the shared drive)
- [ ] Custom soft gripper prototype v1 (end of September, delayed from June)
- [x] World model trained on baseline system (3 different architectures tested, settling on the transformer variant)
- [x] Paper draft on learned representations (submitted to CoRL workshop, decision pending)

Okafor wants us to list the world model work more prominently. It's solid - the $L_2$ error on pixel prediction at 5-step horizon is down to $0.042$ for manipulation-relevant regions, which is better than we expected at this stage. We should mention the data efficiency gains: we get comparable performance with 40% less data than the baseline CNN approach.

The plan from [[2026-08-20 Funding report draft]] was to include the hardware demo in September as a new milestone. That's still on track and will help justify the equipment spending when it comes through.

## Wording

Okafor wants the narrative to be: "The project has strategically reallocated resources toward high-impact research outputs." Which is euphemistic but not false. We genuinely decided that the learned models are more publishable and interesting than a second hardware platform, so we paused equipment orders.

For travel, we're saying we've prioritised internal cross-institutional collaboration (visiting Wei's group in Beijing in July) over conference travel, which is technically true. Less embarrassing than admitting I forgot to register for ICRA.

Marta is drafting new spend projections showing equipment purchases ramping up in Q4 as the gripper components arrive and we scale up the consumables for the larger dataset we need. The consumables line should hit 85-90% by year-end if we do the extended training runs.

## To do before submission

- [ ] Get the gripper vendor's revised delivery schedule in writing and cross-check against our payment schedule
- [ ] Draft the equipment justification section - tie it to the hardware demo milestone
- [ ] Confirm October IROS attendance and add any other confirmed travel
- [ ] Check with Priya on her conference plans (she was talking about a poster somewhere)
- [ ] Review the world model results section for any new numbers from this week's runs
- [ ] Send Okafor the consumables projections and ask if he wants to commit to the extended dataset timeline

Need to get this done before the 25th so there's time for Okafor to loop in his contacts on the funding board. He's relaxed about the underspend but formal submissions require sign-off and he likes the narrative to be clean.
