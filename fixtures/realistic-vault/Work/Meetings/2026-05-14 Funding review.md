---
id: b1175rpf3e
tags:
  - work/meeting
  - work/funding
date: 2026-05-14
attendees: [Dr Okafor, Marta, Qiao]
---

# 2026-05-14 Funding review

## Panel

Three reviewers: Dr Helen Matsuda (Imperial, manipulation), someone from the EPSRC side whose name I didn't catch properly, and Prof. Adeyemi who I think does soft robotics at Edinburgh. Okafor in the room, Marta sat in the back. Felt formal but not hostile. They had our slides printed out with annotations already, so they'd actually read ahead.

## Questions asked

The gripper timeline came up within the first five minutes. Matsuda asked directly: "You're targeting deployment testing by month 18, but the literature review suggests soft actuators at this scale still have consistency issues. What's your contingency?"

I said we're doing parallel tracks - the primary design with the fabric pneumatics, and a backup with silicone casting if needed. She made a note. Asked about failure modes. Asked about testing protocol. I think I answered okay but I wasn't as crisp as I wanted. Should have brought the failure analysis document.

Prof. Adeyemi wanted to know about the world model's training data - how much of it was sim vs real. Real question, not gotcha. I explained the 70/30 split and the domain randomisation we're doing. He seemed satisfied. Asked one follow-up about whether we're planning to publish the training pipeline separately. I said probably, depends on what Okafor wants. He nodded.

The EPSRC person (kept calling her Dr. Chen mentally but I'm 90% sure that's wrong) asked about milestones. Specifically: "Can you walk us through what 'soft gripper integration' means in month 12 versus month 18?" I froze for a second. It's a fair question. We've been loose about it. Mumbled something about integration being assembly and basic testing, deployment being full field testing with the robot arm. She said "We'll need a revised plan. More granular. Two weeks?"

- [x] Check email for formal follow-up request
- [ ] Revise milestone breakdown with Okafor
- [ ] Pin down what "integration" actually entails

## What went well

The world model results. All three lit up when I showed the learning curves from the 6-DoF experiments. Matsuda said, verbatim:

> "This is genuinely impressive. The generalisation to novel objects is better than what I've seen in similar work."

That was... really good to hear. We've been anxious about whether we were overselling it. Apparently not. Adeyemi asked if we'd submitted anywhere yet. I said we're targeting Robotics and Autonomous Systems or maybe IJRR, depending on how the revision goes. He said that sounds right.

The budget narrative seemed fine. We went through the equipment overspend (the extra cameras and the force sensor) and they didn't push back. Marta had done good work justifying that in [[2026-04-08 Funding review prep]].

Tom's postdoc work came up in a good way - they asked if Priya was the postdoc, I said yes, they said her CV looks strong. Small thing but it registers.

## What did not

The gripper feels like a side project to them. Didn't say it outright, but when we were talking timelines, there was this... hesitation. Like they're wondering if we're spreading too thin. The world model is the sexy part. The gripper is the application, but it's hard to show progress on a soft gripper if you're still iterating on the material composition.

My answers on contingency were defensive instead of thoughtful. Should have said something like: "The gripper is the limiting factor, not the model" - own it, don't apologise for it.

Also I think I undersold the preliminary gripper videos. They asked to see them and I showed two clips but spent maybe two minutes on them. Should have gone longer. Should have talked about what we learned from the failures instead of just showing the successes.

> [!warning]
> Need to be more direct in the next presentation about what we actually don't know yet about the gripper design. They respect specificity more than optimism.

## Follow-ups

Formal letter coming in a few days apparently. But the key ask is the milestone revision, two weeks from now. [[2026-05-20 1-1 what did the panel actually say]] - need to book time with Okafor to go through what they actually meant. Some of those questions are easier to interpret after the fact.

Adeyemi said something vague about "staying in touch" on the robotics side - not sure if that means anything or just politeness. Matsuda gave me her email and said to send the new milestone plan to her once it's done.

Cycle home was strange - felt shaky the whole way, which is silly because it went reasonably well. Jess would probably say that's the adrenaline crash. Made 麻婆豆腐 for dinner and didn't taste it. Sam asked how it went, I said "fine, got some feedback" and changed the subject. Not fair to him but I wasn't ready to talk about it.

Anyway. Two weeks. One step at a time.
