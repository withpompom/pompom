## What she said

Priya went through [[Eval protocol]] on Friday and flagged three things. First, the object placement grid - she's right that a fixed 5x4 doesn't generalize well if we're testing contact dynamics. Second, blind trial order. I'd randomized tasks but not policy order within each task, which is sloppy. Third, Wilson intervals instead of binomial CIs for the success rates. She sent me two papers on this; apparently they have better coverage properties and are more principled when you're reporting small-n results. All fair points.

Also mentioned that [[Success rate is not enough]] - which I already knew, but she's pushing for a structured failure taxonomy across trials rather than just logging notes. She wants to cross-reference with [[Priya#Current work]] on contact-rich evaluation, see if there are patterns in grasp failure modes that matter for her contact model.

## What I will change

The object placement will be random within a bounded region now, with constraints only for table edge safety. That's better. Trial order gets shuffled per task per policy, proper randomization. And I'll compute the Wilson intervals - it's annoying to implement but defensible, and it'll make the paper stronger if reviewers push back on confidence bounds.

The failure taxonomy I'll structure as: grasp failure, object slip during transfer, collision, positioning error, timeout. Should be orthogonal enough.

> [!note]
> Remember to document the random seed for placement and order. Makes it reproducible.

## Disagreements

I resent this a bit because it pushes the timeline back - rewriting the evaluation code takes time I didn't budget, and I wanted to start real robot runs next week. She's not wrong, though. It's just frustrating when you're eager to run experiments and someone asks you to be rigorous first.

Also: the Wilson interval thing feels like she's showing off a bit. Binomial CIs are standard in the field. But then again, we're doing 20 trials per condition, which is genuinely small, so maybe she has a point. I'll let it go.

#research/robot-learning
