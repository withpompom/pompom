---
id: agzahmdq5k
---

# Exposure maths

## Exposure value

Exposure value (EV) is a single number that combines aperture and shutter speed. It's useful because any combination of f-stop and shutter speed that produces the same EV will give the same exposure. The math is:

$$EV = \log_2\left(\frac{f^2}{t}\right)$$

where $f$ is the f-number and $t$ is the shutter speed in seconds.

More practically: each stop of light (halving or doubling exposure) changes EV by 1. So if you meter a scene and get EV 12, you could shoot at f/4 1/125s, or f/2.8 1/250s, or f/5.6 1/60s - all EV 12, all the same exposure.

The formula for any film speed: $EV_{100} = \log_2(L_v) + 3$ where $L_v$ is luminance in cd/m². But honestly, just remember: EV 15 is bright sunlight, EV 5 is twilight indoors, EV -1 is dim room light.

Key point: EV assumes a standard 18% grey card. Meter off skin, not snow.

## Sunny 16

The sunny 16 rule is the fastest way to get correct exposure without a meter. On a sunny day:

- Set aperture to f/16
- Set shutter speed to the reciprocal of ISO: so for ISO 400, use 1/400s (or 1/500s close enough)
- This gives EV 15, which is standard for direct sunlight

Variations by conditions:

| Conditions | Aperture | Notes |
|---|---|---|
| Bright sun, hard shadows | f/16 | Standard |
| Slight overcast | f/11 | +1 stop |
| Cloudy, no shadows | f/8 | +2 stops |
| Heavy cloud or shade | f/5.6 | +3 stops |

For faster film at box speed: Portra 400 in bright sun gives f/16 1/400s, which is workable but slow. You'll often want to open up a stop or two, or use an ND filter if shooting wide open.

I used this constantly on [[Portra 400 Hackney Marshes]], though autumn light is never as predictable as summer sun.

## Reciprocity

Film is not perfectly linear at long exposures. Reciprocity failure means that at exposures beyond a few seconds, the film becomes less sensitive. A meter-indicated exposure is no longer correct - you must add extra exposure.

The "rule of thumb" for colour negative (Portra, Ektar, Gold): add $0.5$ stops per doubling of exposure time past 1 second.

More precisely, you apply a correction factor $c$:

$$t_{corrected} = t_{metered} \times c$$

For Kodak Portra 400 specifically:
- 1s: no correction
- 2s: add 0.3 stops ($c = 1.25$)
- 4s: add 0.5 stops ($c = 1.41$)
- 8s: add 1 stop ($c = 2.0$)
- 15s: add 1.3 stops ($c = 2.46$)

Colour casts also shift. Portra 400 goes warm (yellow/red) at long exposures - which is sometimes nice, but you might need an 80A (blue) correction filter if you're being strict. Check the Kodak datasheet for exact corrections.

Black and white (HP5, Tri-X) needs less correction - roughly 0.3 stops per doubling. CineStill 800T is tungsten balanced and goes very pink without correction.

## Worked examples

**Example 1: Night street, Hackney, Portra 400**

You're shooting at night, tripod mounted, somewhere with streetlights. Meter reads EV 2, which suggests: f/2.8 at 4 seconds.

- Indicated: 4s at f/2.8
- Reciprocity correction for 4s: +0.5 stops
- Actual exposure: $4 \times 1.41 = 5.7$ seconds, so call it 6s
- Shoot: f/2.8 at 6 seconds

But check: does the scene have warm tungsten light (sodium or LED)? Portra 400 will go very warm. You might rate it at EV 2.5 instead (shoot one stop faster, to 3 seconds corrected), or add a slight 80B (weak blue) filter.

**Example 2: Evening dusk, Portra at box speed**

Dusk in Hackney Marshes, maybe EV 5 total. You want f/5.6 for reasonable depth. That's 1/125s - already fast enough that reciprocity is trivial. Shoot 1/125 at f/5.6, no correction needed. This is why [[Film stock shortlist]] keeps Portra at the top for versatility.

**Example 3: Long exposure, 15 seconds**

Dusk, tripod, 15-second metered exposure at f/8. 

- Indicated: 15s at f/8
- Reciprocity correction for 15s: add 1.3 stops
- Actual: $15 \times 2.46 = 37$ seconds

That's getting long. Wind might shake the tripod, and your colour will be decisively warm - could be beautiful, could be unusable. Bracket: shoot at 30s, 40s, 50s if you have time.

Always bracket night film. The maths is a guideline, but film stocks vary batch to batch, and reciprocity tables are empirical.

#photography #photography/film
