// Pompom the hamster, in each of its moods. One drawing: the body, ears, whiskers and feet are the
// original's and never move; a mood changes only the eyes, the mouth, what the paws hold, and a
// small mark beside the head. Its own warm colours, never agent blue, which belongs to agents.
import type { ReactNode } from "react";

export type Mood =
  | "content"
  | "writing"
  | "reading"
  | "studying"
  | "curious"
  | "celebrating"
  | "happy"
  | "gentle"
  | "tea"
  | "sleepy"
  | "secret"
  | "surprised"
  | "worried"
  | "searching"
  | "exploring"
  | "tinkering"
  | "alert"
  | "focusing";

const OUTLINE = "#A89B94";
const INK = "#16181D";
const SEED = "#33363F";
const PAW = "#F9D0D7";
const PAW_LINE = "#E3A9B5";
const MOUTH = "#C9647C";
const MARK = "#A89B94";
const GOLD = "#F2C94C";

type Eyes = "open" | "happy" | "closed" | "wide" | "down" | "wink" | "worried" | "raised" | "teary";
type Mouth = "smile" | "open" | "o" | "wavy" | "small";
type Hands =
  | "seed"
  | "pencil"
  | "book"
  | "cup"
  | "lens"
  | "up"
  | "hush"
  | "map"
  | "spanner"
  | "none";
type Mark =
  | "zzz"
  | "sparkles"
  | "question"
  | "drop"
  | "steam"
  | "confetti"
  | "bang"
  | "gear"
  | "bell"
  | "none";

const LOOKS: Record<
  Mood,
  { eyes: Eyes; mouth: Mouth; hands: Hands; mark: Mark; glasses?: boolean; band?: boolean }
> = {
  content: { eyes: "open", mouth: "smile", hands: "seed", mark: "none" },
  writing: { eyes: "down", mouth: "small", hands: "pencil", mark: "none" },
  reading: { eyes: "down", mouth: "smile", hands: "book", mark: "none" },
  studying: { eyes: "open", mouth: "small", hands: "book", mark: "none", glasses: true },
  curious: { eyes: "raised", mouth: "small", hands: "seed", mark: "question" },
  celebrating: { eyes: "happy", mouth: "open", hands: "up", mark: "confetti" },
  happy: { eyes: "happy", mouth: "open", hands: "seed", mark: "sparkles" },
  gentle: { eyes: "teary", mouth: "small", hands: "seed", mark: "none" },
  tea: { eyes: "happy", mouth: "smile", hands: "cup", mark: "steam" },
  sleepy: { eyes: "closed", mouth: "small", hands: "seed", mark: "zzz" },
  secret: { eyes: "wink", mouth: "small", hands: "hush", mark: "none" },
  surprised: { eyes: "wide", mouth: "o", hands: "seed", mark: "bang" },
  worried: { eyes: "worried", mouth: "wavy", hands: "seed", mark: "drop" },
  searching: { eyes: "wide", mouth: "small", hands: "lens", mark: "none" },
  exploring: { eyes: "open", mouth: "smile", hands: "map", mark: "none" },
  tinkering: { eyes: "down", mouth: "small", hands: "spanner", mark: "gear" },
  alert: { eyes: "wide", mouth: "small", hands: "seed", mark: "bell" },
  focusing: { eyes: "closed", mouth: "small", hands: "seed", mark: "none", band: true },
};

/** What each mood says, for its tooltip. */
export const SAYS: Record<Mood, string> = {
  content: "Pompom is keeping you company.",
  writing: "Pompom is writing along with you.",
  reading: "Pompom is reading.",
  studying: "Pompom puts on its glasses for the maths and code.",
  curious: "Pompom is curious: this note asks questions.",
  celebrating: "Every task here is done.",
  happy: "Pompom is happy: this note sounds glad.",
  gentle: "Pompom is here with you.",
  tea: "Pompom is having tea with this note.",
  sleepy: "Pompom is dozing until there is something to read.",
  secret: "This note is private. Pompom keeps it to itself.",
  surprised: "This note just changed from somewhere else.",
  worried: "Something needs you: a save did not go through.",
  searching: "Pompom is searching.",
  exploring: "Pompom is exploring the graph of your notes.",
  tinkering: "Pompom is tinkering with the settings alongside you.",
  alert: "A reminder is waiting on you.",
  focusing: "Pompom is focusing with you.",
};

export const MOODS = Object.keys(LOOKS) as Mood[];

const line = { fill: "none", strokeLinecap: "round", strokeLinejoin: "round" } as const;

function eyes(kind: Eyes): ReactNode {
  const open = (cy = 76, ry = 11.5, rx = 10) => (
    <>
      <ellipse cx="55" cy={cy} rx={rx} ry={ry} fill={INK} />
      <ellipse cx="105" cy={cy} rx={rx} ry={ry} fill={INK} />
      <circle cx="58.5" cy={cy - 5} r={ry > 12 ? 4.6 : 3.8} fill="#FFFFFF" />
      <circle cx="108.5" cy={cy - 5} r={ry > 12 ? 4.6 : 3.8} fill="#FFFFFF" />
      <circle cx="51.5" cy={cy + 6} r="1.8" fill="#FFFFFF" fillOpacity=".85" />
      <circle cx="101.5" cy={cy + 6} r="1.8" fill="#FFFFFF" fillOpacity=".85" />
    </>
  );
  const arc = (x: number) => (
    <path d={`M${x - 10} 80q10-13 20 0`} {...line} stroke={INK} strokeWidth="4.5" />
  );
  switch (kind) {
    case "open":
      return open();
    case "wide":
      return open(75, 13.5, 11.5);
    case "happy":
      return (
        <>
          {arc(55)}
          {arc(105)}
        </>
      );
    case "closed":
      return (
        <>
          <path d="M45 77q10 8 20 0" {...line} stroke={INK} strokeWidth="4" />
          <path d="M95 77q10 8 20 0" {...line} stroke={INK} strokeWidth="4" />
        </>
      );
    case "down":
      // Looking down at the page: the shine low in the eye.
      return (
        <>
          <ellipse cx="55" cy="78" rx="10" ry="11" fill={INK} />
          <ellipse cx="105" cy="78" rx="10" ry="11" fill={INK} />
          <circle cx="56" cy="83" r="3.6" fill="#FFFFFF" />
          <circle cx="106" cy="83" r="3.6" fill="#FFFFFF" />
        </>
      );
    case "wink":
      return (
        <>
          <ellipse cx="55" cy="76" rx="10" ry="11.5" fill={INK} />
          <circle cx="58.5" cy="71" r="3.8" fill="#FFFFFF" />
          {arc(105)}
        </>
      );
    case "worried":
      return (
        <>
          {open(78, 10.5)}
          <path d="M44 60l19-6M116 60l-19-6" {...line} stroke={OUTLINE} strokeWidth="3.2" />
        </>
      );
    case "raised":
      return (
        <>
          {open()}
          <path d="M95 56q10-8 21-1" {...line} stroke={OUTLINE} strokeWidth="3.2" />
        </>
      );
    case "teary":
      return (
        <>
          {open(77, 11)}
          <path d="M45 63q9-1 18-7M115 63q-9-1-18-7" {...line} stroke={OUTLINE} strokeWidth="3" />
          <path d="M47 89q-4 7 0 10q4-3 0-10Z" fill="#9CC9EE" />
        </>
      );
  }
}

function mouth(kind: Mouth): ReactNode {
  const nose = <path d="M75 87.5Q80 85.5 85 87.5Q84.5 92 80 94Q75.5 92 75 87.5Z" fill="#EE9BAB" />;
  switch (kind) {
    case "smile":
      return (
        <>
          {nose}
          <path
            d="M80 94v3m0 0q-4 5-9 1.5m9-1.5q4 5 9 1.5"
            {...line}
            stroke={MOUTH}
            strokeWidth="1.8"
          />
        </>
      );
    case "small":
      return (
        <>
          {nose}
          <path d="M80 94v2.5m-4 2q4 2.5 8 0" {...line} stroke={MOUTH} strokeWidth="1.8" />
        </>
      );
    case "open":
      return (
        <>
          {nose}
          <path d="M71 97q9 2 18 0q-2 10-9 10t-9-10Z" fill={MOUTH} />
          <path d="M75 103q5 3 10 0" {...line} stroke="#F2AEBB" strokeWidth="2.4" />
        </>
      );
    case "o":
      return (
        <>
          {nose}
          <ellipse cx="80" cy="101" rx="3.6" ry="4.4" fill={MOUTH} />
        </>
      );
    case "wavy":
      return (
        <>
          {nose}
          <path d="M71 101q3-3 6 0t6 0t6 0" {...line} stroke={MOUTH} strokeWidth="1.8" />
        </>
      );
  }
}

const paw = (cx: number, cy: number, angle: number) => (
  <ellipse
    cx={cx}
    cy={cy}
    rx="9"
    ry="7"
    fill={PAW}
    stroke={PAW_LINE}
    strokeWidth="1.5"
    transform={`rotate(${angle} ${cx} ${cy})`}
  />
);

function hands(kind: Hands): ReactNode {
  switch (kind) {
    case "seed":
      return (
        <>
          <path d="M80 106C91 112 92 131 80 140C68 131 69 112 80 106Z" fill={SEED} />
          <path
            d="M80 111.5v23M75 116q-2 9 1.5 17M85 116q2 9-1.5 17"
            {...line}
            stroke="#F3EEEA"
            strokeWidth="1.5"
          />
          {paw(67, 126, -22)}
          {paw(93, 126, 22)}
        </>
      );
    case "pencil":
      return (
        <g>
          <g transform="rotate(35 80 124)">
            <rect
              x="74"
              y="96"
              width="12"
              height="40"
              rx="1.5"
              fill={GOLD}
              stroke={OUTLINE}
              strokeWidth="1.5"
            />
            <rect
              x="74"
              y="92"
              width="12"
              height="7"
              rx="2"
              fill="#F7BFC9"
              stroke={OUTLINE}
              strokeWidth="1.5"
            />
            <path
              d="M74 136h12l-6 12Z"
              fill="#F3E3CF"
              stroke={OUTLINE}
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
            <path d="M78 144h4l-2 4Z" fill={SEED} />
          </g>
          {paw(70, 128, -10)}
          {paw(92, 118, 30)}
        </g>
      );
    case "book":
      return (
        <>
          <path d="M80 112L52 106v32l28 6l28-6v-32Z" fill={SEED} />
          <path
            d="M80 110L55 104v30l25 6Z"
            fill="#FFFFFF"
            stroke={OUTLINE}
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M80 110L105 104v30l-25 6Z"
            fill="#FFFFFF"
            stroke={OUTLINE}
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M60 113l15 3M60 119l15 3M60 125l15 3M85 116l15-3M85 122l15-3M85 128l15-3"
            {...line}
            stroke="#D5CAC3"
            strokeWidth="1.4"
          />
          {paw(55, 134, -15)}
          {paw(105, 134, 15)}
        </>
      );
    case "cup":
      return (
        <>
          <path d="M94 116q12 0 10 10t-12 8" {...line} stroke={OUTLINE} strokeWidth="3" />
          <path
            d="M64 110h32v20q0 10-10 10h-12q-10 0-10-10Z"
            fill="#FFFFFF"
            stroke={OUTLINE}
            strokeWidth="1.8"
          />
          <ellipse cx="80" cy="111" rx="15" ry="3" fill="#C9A27A" />
          <path d="M70 124q10 4 20 0" {...line} stroke="#F7BFC9" strokeWidth="2.4" />
          {paw(63, 128, -20)}
          {paw(97, 128, 20)}
        </>
      );
    case "lens":
      return (
        <>
          <path d="M88 124L72 144" {...line} stroke={SEED} strokeWidth="6" />
          <circle
            cx="97"
            cy="111"
            r="14"
            fill="#EAF4FB"
            fillOpacity=".75"
            stroke={SEED}
            strokeWidth="4"
          />
          <path d="M90 105q4-5 10-4" {...line} stroke="#FFFFFF" strokeWidth="2.4" />
          {paw(74, 140, -30)}
          {paw(64, 124, -22)}
        </>
      );
    case "spanner":
      // A small open-ended spanner, held at the end of its handle like the magnifying glass.
      return (
        <>
          <path d="M98 108L70 146" {...line} stroke={SEED} strokeWidth="6" />
          <g transform="rotate(-36 102 102)">
            <circle cx="102" cy="102" r="11.5" fill={SEED} />
            <rect x="97.5" y="86" width="9" height="13.5" rx="1.5" fill="#FFFFFF" />
          </g>
          {paw(74, 142, -34)}
          {paw(60, 126, -22)}
        </>
      );
    case "up":
      // Both paws thrown up, outside the body's outline.
      return (
        <>
          <path
            d="M24 92q-14-14-14-34M136 92q14-14 14-34"
            {...line}
            stroke={OUTLINE}
            strokeWidth="2"
          />
          {paw(10, 52, -15)}
          {paw(150, 52, 15)}
        </>
      );
    case "hush":
      return (
        <>
          {paw(74, 99, -30)}
          {paw(86, 99, 30)}
        </>
      );
    case "map":
      return (
        <>
          <rect
            x="56"
            y="104"
            width="48"
            height="34"
            rx="4"
            fill="#FFFFFF"
            stroke={OUTLINE}
            strokeWidth="1.6"
          />
          <path
            d="M66 128L78 114L94 122L88 132M78 114L88 132"
            {...line}
            stroke={MARK}
            strokeWidth="1.6"
          />
          <circle cx="66" cy="128" r="3.4" fill="#2E8B62" />
          <circle cx="78" cy="114" r="4" fill="#D9772B" />
          <circle cx="94" cy="122" r="3.4" fill={MOUTH} />
          <circle cx="88" cy="132" r="2.8" fill={SEED} />
          {paw(58, 132, -20)}
          {paw(102, 132, 20)}
        </>
      );
    case "none":
      return null;
  }
}

const star = (x: number, y: number, r: number) => (
  <path
    key={`${x},${y}`}
    d={`M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}Z`}
    fill={GOLD}
  />
);

/** A small gear: `teeth` square teeth between radius `inner` and `outer`, round its centre. */
function gearPath(cx: number, cy: number, outer: number, inner: number, teeth: number): string {
  const pts: string[] = [];
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = i * step - Math.PI / 2;
    const at = (r: number, t: number) =>
      `${(cx + r * Math.cos(t)).toFixed(2)} ${(cy + r * Math.sin(t)).toFixed(2)}`;
    pts.push(
      at(inner, a - step * 0.32),
      at(outer, a - step * 0.2),
      at(outer, a + step * 0.2),
      at(inner, a + step * 0.32),
    );
  }
  return `M${pts.join("L")}Z`;
}

function mark(kind: Mark): ReactNode {
  switch (kind) {
    case "zzz":
      return (
        <path
          d="M130 6h8l-8 8h8M144-6h11l-11 11h11M158-16h7l-7 7h7"
          {...line}
          stroke={MARK}
          strokeWidth="3"
        />
      );
    case "sparkles":
      return (
        <>
          {star(8, 30, 9)}
          {star(152, 18, 8)}
          {star(156, 132, 6)}
        </>
      );
    case "question":
      return (
        <>
          <path d="M141 4q0-9 9-9t9 8q0 5-9 9v5" {...line} stroke={MARK} strokeWidth="4" />
          <circle cx="150" cy="26" r="2.6" fill={MARK} />
        </>
      );
    case "drop":
      return <path d="M138 50q-7 10-1 15q7-4 1-15Z" fill="#9CC9EE" />;
    case "steam":
      return (
        <path
          d="M110 98q-4-5 0-10t0-10M118 100q-4-5 0-10t0-10"
          {...line}
          stroke="#D5CAC3"
          strokeWidth="2.6"
        />
      );
    case "confetti":
      return (
        <>
          <rect
            x="44"
            y="-6"
            width="6"
            height="10"
            rx="1.5"
            fill={GOLD}
            transform="rotate(25 47 -1)"
          />
          <rect
            x="108"
            y="-10"
            width="6"
            height="10"
            rx="1.5"
            fill="#F7BFC9"
            transform="rotate(-30 111 -5)"
          />
          <rect
            x="4"
            y="12"
            width="6"
            height="10"
            rx="1.5"
            fill="#9CC9EE"
            transform="rotate(-20 7 17)"
          />
          <rect
            x="150"
            y="10"
            width="6"
            height="10"
            rx="1.5"
            fill="#B8E0C8"
            transform="rotate(35 153 15)"
          />
          <circle cx="80" cy="-10" r="3" fill="#F7BFC9" />
          <circle cx="30" cy="-4" r="2.6" fill="#B8E0C8" />
          <circle cx="132" cy="2" r="2.6" fill={GOLD} />
        </>
      );
    case "bell":
      // A small bell, swung a little, beside the head.
      return (
        <g transform="rotate(14 150 8)">
          <path
            d="M150 -6a9 9 0 0 1 9 9v8l3 4h-24l3-4v-8a9 9 0 0 1 9-9z"
            fill={GOLD}
            stroke={MARK}
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <circle cx="150" cy="18" r="3" fill={MARK} />
        </g>
      );
    case "gear":
      return (
        <>
          <path d={gearPath(149, 8, 10.5, 7.8, 8)} fill={MARK} />
          <circle cx="149" cy="8" r="3.4" fill="#FFFFFF" />
        </>
      );
    case "bang":
      return (
        <>
          <path d="M150 -10v18" {...line} stroke={MARK} strokeWidth="4.5" />
          <circle cx="150" cy="17" r="2.8" fill={MARK} />
        </>
      );
    case "none":
      return null;
  }
}

/** The hamster in a mood, as an SVG sized by its container. */
export function Mascot({ mood, size = 40, title }: { mood: Mood; size?: number; title?: string }) {
  const look = LOOKS[mood];
  return (
    <svg
      className="mascot"
      data-mood={mood}
      viewBox="-12 -20 184 200"
      width={size}
      height={(size * 200) / 184}
      role="img"
      aria-label={title || SAYS[mood]}
      // An empty title: beside words that already say it, so hidden from screen readers.
      aria-hidden={title === "" ? true : undefined}
    >
      <title>{title || SAYS[mood]}</title>
      <ellipse cx="80" cy="171" rx="46" ry="5" fill={INK} fillOpacity=".08" />
      <circle cx="35" cy="36" r="15" fill="#FFFFFF" stroke={OUTLINE} strokeWidth="2" />
      <circle cx="125" cy="36" r="15" fill="#FFFFFF" stroke={OUTLINE} strokeWidth="2" />
      <circle cx="36" cy="37.5" r="9.5" fill="#F7BFC9" />
      <circle cx="124" cy="37.5" r="9.5" fill="#F7BFC9" />
      <circle cx="37.5" cy="39.5" r="5.5" fill="#F2AEBB" />
      <circle cx="122.5" cy="39.5" r="5.5" fill="#F2AEBB" />
      <path
        d="M68 28Q69 12 79 20Q85 8 92 28z"
        fill="#FFFFFF"
        stroke={OUTLINE}
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path
        d="M80 22C108 22 132 40 139 66C142 78 152 86 152 100C152 112 147 122 146 132C144 154 118 168 80 168C42 168 16 154 14 132C13 122 8 112 8 100C8 86 18 78 21 66C28 40 52 22 80 22Z"
        fill="#FFFFFF"
      />
      <path
        d="M152 100C152 112 147 122 146 132C144 154 118 168 80 168C42 168 16 154 14 132C13 122 8 112 8 100C14 136 44 156 80 156C116 156 146 136 152 100Z"
        fill="#F1EAE5"
      />
      <path
        d="M80 22C108 22 132 40 139 66C142 78 152 86 152 100C152 112 147 122 146 132C144 154 118 168 80 168C42 168 16 154 14 132C13 122 8 112 8 100C8 86 18 78 21 66C28 40 52 22 80 22Z"
        fill="none"
        stroke={OUTLINE}
        strokeWidth="2"
      />
      <path
        d="M70 41q4-6 8-1M82 40q4-6 9 0M22 112q-1 6 3 10M138 112q1 6-3 10"
        {...line}
        stroke="#D5CAC3"
        strokeWidth="1.6"
      />
      <ellipse
        cx="34"
        cy="98"
        rx="11"
        ry="6.5"
        fill="#F9C9D2"
        fillOpacity={mood === "secret" ? 1 : 0.85}
      />
      <ellipse
        cx="126"
        cy="98"
        rx="11"
        ry="6.5"
        fill="#F9C9D2"
        fillOpacity={mood === "secret" ? 1 : 0.85}
      />
      <path
        d="M32 90q-13-5-27-4M32 95q-14 1-26 7M128 90q13-5 27-4M128 95q14 1 26 7"
        {...line}
        stroke="#B5A9A2"
        strokeWidth="1.1"
      />
      {eyes(look.eyes)}
      {look.glasses ? (
        <path
          d="M40 76a15 15 0 1 0 30 0a15 15 0 1 0 -30 0M90 76a15 15 0 1 0 30 0a15 15 0 1 0 -30 0M70 74q10-5 20 0"
          {...line}
          stroke={SEED}
          strokeWidth="2.6"
        />
      ) : null}
      {look.band ? (
        <path d="M30 60 Q80 40 130 60" {...line} stroke={MOUTH} strokeWidth="6" />
      ) : null}
      {look.hands === "hush" ? null : mouth(look.mouth)}
      {hands(look.hands)}
      <ellipse cx="55" cy="165" rx="12.5" ry="6" fill={PAW} stroke={PAW_LINE} strokeWidth="1.5" />
      <ellipse cx="105" cy="165" rx="12.5" ry="6" fill={PAW} stroke={PAW_LINE} strokeWidth="1.5" />
      <path
        d="M51 161v4M56 160.5v4.5M101 161v4M106 160.5v4.5"
        {...line}
        stroke={PAW_LINE}
        strokeWidth="1.3"
      />
      {mark(look.mark)}
    </svg>
  );
}
