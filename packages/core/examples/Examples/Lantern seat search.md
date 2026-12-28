---
tags: [lantern, code]
---
An example from Pompom, showing how code and a little maths look in a note.

# Lantern seat search

When someone asks for a seat, Lantern scores every free one and offers the best. The score is simple on purpose: quiet matters most, then light, then being near the door.

$$
\text{score} = 3q + 2l - d
$$

where $q$ is how quiet the spot usually is, $l$ is how much daylight it gets, and $d$ is how far it is from the entrance, each between 0 and 1.

```ts
type Seat = { id: string; free: boolean; quiet: number; light: number; distance: number };

function bestSeat(seats: Seat[]): Seat | undefined {
  const score = (s: Seat) => 3 * s.quiet + 2 * s.light - s.distance;
  return seats
    .filter((s) => s.free)
    .sort((a, b) => score(b) - score(a))[0];
}
```

Tomas wanted something cleverer. Ines pointed out that people can tell when a choice is explained in one sentence, and they trust it more. The simple version stayed.

Part of [[Examples/Project Lantern|Project Lantern]].
