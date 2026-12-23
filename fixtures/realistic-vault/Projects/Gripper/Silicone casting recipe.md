---
status: active
---

# Silicone casting recipe

## Before you start

Check the mould is in good condition - no cracks or deformation from previous pours. Clean it thoroughly with IPA and let it dry completely, otherwise you'll get trapped bubbles and a ruined part. Temperature matters: room temp should be 20-23°C. If it's colder the cure slows down, hotter and the pot life shrinks. I learned this the hard way last winter when the lab was cold and nothing cured properly.

Weigh out your silicone and hardener on a scale accurate to at least 0.1g. Smooth-On Ecoflex 00-30 is what we use - it's fast enough to work with but gives decent demoulding time. The ratio is 1:1 by volume but 1:1.15 by weight (A:B). Get this wrong and the cure is incomplete or too fast. I use a spreadsheet now because I can't do mental maths at 9am. #project/gripper #hardware/silicone

Apply [[Mould release]] before every pour. This is non-negotiable. I stopped doing it once thinking it would save time. The finger stuck so badly I had to destroy the mould trying to extract it.

## Mixing

Pour the two components into a paper cup - disposable, cheap, and you won't get silicone all over your nice glassware. Use separate syringes or graduated cylinders for A and B so you don't cross-contaminate. Mix slowly for 2-3 minutes, scraping the sides and bottom frequently. Fast mixing introduces air, which you'll spend time removing later anyway. The mixture should be a uniform translucent pale yellow with no streaks of hardener.

> [!tip]
> Mix in a paper cup so you can see colour changes clearly, and the paper doesn't stick to cured silicone like plastic does.

I usually make notes of the ambient temp and time mixed in my lab book. Sound paranoid but when something goes wrong you need to know if it's a procedure issue or environmental.

## Degassing

This is the step everyone rushes and then complains about bubbles. Use a vacuum chamber. Pour the mixed silicone into a plastic cup (rigid, not flimsy), put it in the chamber, and pull to about 0.5 bar absolute. You'll see the mixture expand and bubble like a volcano. Leave it under vacuum for 3 minutes - no less. The bubbles will collapse and float to the surface, then pop. After 3 minutes, release the vacuum slowly (sudden pressure change can bring bubbles back).

Watch it happen at least once. If you just set a timer and walk away you'll miss the moment when it actually degasses, and you might pull it out too early and reinject air. The mixture will look different - less frothy, more glossy.

## Pouring

Work quickly now. The pot life of Ecoflex 00-30 is about 15 minutes, though in a warm lab it's closer to 10. Pour slowly into the mould, tilting it slightly so the silicone flows into corners and fills from one edge. This minimises trapped air better than pouring straight down into the middle. If you have a complex mould, pour very slowly and tilt as needed.

For the soft gripper fingers, pour so that the strain-limiting layer mould fills first, then the main body cavity. I use a pipette for fine control on the delicate bits. Make sure the whole mould is filled - any air pockets become voids in the part and it'll fail under load.

| Component | Volume (ml) | Weight A (g) | Weight B (g) |
|-----------|------------|-------------|-------------|
| Ecoflex 00-30 A | 50 | 52 | - |
| Ecoflex 00-30 B | 50 | - | 59.8 |

## Curing

Leave the mould alone for 4 hours at room temperature. The part will cure from the outside in. After 4 hours it'll be demoldable but not fully cured - it takes 24 hours to reach full hardness and tear strength. I often demould after 4 hours and let the part finish curing on a rack.

Don't move the mould around or vibrate it. Don't open the chamber or check on it every 10 minutes. Just wait. Use this time to clean up, review the [[Mould print settings]] for the next iteration, or finish something else.

## Demoulding

The part should release cleanly if you used mould release properly. Flexible moulds (I mostly use 3D printed PLA) can be peeled back - start at one corner and peel slowly. If you meet resistance, stop. Work around to another corner. Don't just yank it.

For rigid moulds, use a flat tool or compressed air to break the seal at the edges first, then carefully work the part out. Take your time. A finger takes maybe 2-3 minutes to demould carefully. Rushing costs more than slowness.

- [x] inspect demoulded part for voids or surface defects
- [x] trim any excess silicone from mould edges
- [ ] post-cure at 80°C for 4 hours (only if high tear strength is critical)

## Things that go wrong

**Bubbles in the final part**: You didn't degas enough, or you poured too fast and created new bubbles. 3 minutes minimum, and pour like you mean it to be slow.

**Incomplete cure or tacky surface**: Temperature was too cold, or the hardener ratio was off. Check your scale. Check the thermometer. Smooth-On has batch variation too - old bottles of hardener cure slower.

**Mould stuck**: This is [[Mould release]] failing. Either you didn't apply it, didn't apply enough, or didn't let it dry. That Ease Release 200 needs 5 minutes to set.

**Layer separation later**: That's [[Delamination]]. It happens after cycling when you've cast the strain limiter and body separately. Plasma treatment of mould surfaces before casting helps. Some people use a thin primer layer of undiluted silicone first, then pour the main batch.

**Part tears easily or has low tear strength**: Could be incomplete cure, could be too much hardener (which makes it brittle), could be tiny voids you didn't see. For gripper fingers especially, the tear strength matters. If it keeps failing, do the 80°C post-cure.
