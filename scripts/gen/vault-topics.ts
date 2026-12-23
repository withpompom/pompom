// The user and the topics behind fixtures/realistic-vault. Written by hand, not generated, so the
// shape of the vault (how many notes, which folders, which languages, which tags are private) is
// fixed and only the words come from a model.

export const PERSON = `Qiao Lin (乔琳), 34, a robotics researcher at a university lab in London. She
works on learned world models for robot manipulation and leads a small project building a soft
gripper. She grew up in Chengdu and did her degree there before a PhD in the UK, so she thinks and
writes in both English and Chinese, often switching mid-sentence. She lives in Hackney with her
partner Sam, who is learning Mandarin. Her parents are in Chengdu and she calls them on Sundays.
Outside work: training for a half marathon, film and digital photography (a Fuji X100V and an old
Olympus OM-1), Sichuan cooking, gongfu tea, guitar (beginner), cycling, Go (围棋), and she is
re-learning to write Chinese characters by hand and reading classical poems. Colleagues: Priya
(postdoc), Tom (PhD student), Dr Okafor (her PI), Wei (visiting student), Marta (lab manager).
Friends: Jess, 小雨, Daniel. She writes notes for herself: terse, practical, sometimes moody, never
written for an audience.`;

export type Lang = "en" | "zh" | "mixed";

export type Topic = {
  key: string;
  name: string;
  /** Folder in the vault, without a trailing slash. */
  folder: string;
  count: number;
  /** Share of notes in English, Chinese and mixed. */
  langs: [number, number, number];
  /** The topic's root tag and nested tags the notes may use. */
  tags: string[];
  /** What the notes in this topic are about, for the planner. */
  about: string;
  /** Extra instructions for the planner, such as a few notes that should carry a private tag. */
  extra?: string;
  /** Typed properties notes in this topic may carry. */
  props?: string;
};

export const TOPICS: Topic[] = [
  {
    key: "world-models",
    name: "World models research",
    folder: "Research/World models",
    count: 100,
    langs: [0.7, 0.1, 0.2],
    tags: ["research", "research/world-models", "research/world-models/latent", "idea", "todo"],
    about:
      "Her main research: latent dynamics models, video prediction, model-based RL, planning in latent space, evaluation of world models, experiment logs, failed runs, results tables, ideas for the next paper.",
    props: "status (draft|active|done), project",
  },
  {
    key: "robot-learning",
    name: "Robot learning",
    folder: "Research/Robot learning",
    count: 70,
    langs: [0.7, 0.1, 0.2],
    tags: ["research", "research/robot-learning", "research/sim2real", "idea"],
    about:
      "Imitation learning, diffusion policies, reinforcement learning, sim-to-real, teleoperation data collection, benchmarks, concepts explained to herself.",
  },
  {
    key: "papers",
    name: "Papers read",
    folder: "Papers",
    count: 120,
    langs: [0.75, 0.05, 0.2],
    tags: ["paper", "paper/to-reread", "research/world-models", "research/robot-learning"],
    about:
      "One note per paper she read: real, well-known papers in ML and robotics (World Models, DreamerV3, Diffusion Policy, RT-2, Decision Transformer, MuZero, Attention Is All You Need, and so on). Title is the paper's short name. Her summary, what she liked, doubts, how it relates to her work.",
    props: "authors (short), year, venue, read (date)",
  },
  {
    key: "gripper",
    name: "Gripper project",
    folder: "Projects/Gripper",
    count: 80,
    langs: [0.65, 0.15, 0.2],
    tags: ["project/gripper", "hardware", "hardware/3d-printing", "todo"],
    about:
      "Building a soft pneumatic gripper: design iterations (v1, v2, v3), finger materials, silicone casting, sensors, control code, test logs, parts lists, supplier notes, failures.",
    extra: "Two or three notes about parts costs and the budget carry the tag money.",
    props: "status, version",
  },
  {
    key: "meetings",
    name: "Work meetings",
    folder: "Work/Meetings",
    count: 90,
    langs: [0.7, 0.1, 0.2],
    tags: ["work/meeting", "work", "todo"],
    about:
      "Meeting notes: weekly lab meeting, 1:1s with Dr Okafor, reading group, project syncs, a funding review, a seminar. Titles start with the date in the form YYYY-MM-DD, then a short name, e.g. '2026-09-14 Lab meeting'. Dates between 2026-03-01 and 2026-10-07. Attendees, decisions, action items as tasks.",
    props: "date, attendees (list)",
  },
  {
    key: "lab",
    name: "Lab admin and teaching",
    folder: "Work/Lab",
    count: 40,
    langs: [0.8, 0.1, 0.1],
    tags: ["work", "work/teaching", "work/admin"],
    about:
      "Teaching a robotics course, marking, supervising Tom, lab safety, compute cluster how-tos, conference travel forms, grant reporting.",
  },
  {
    key: "cooking",
    name: "Cooking",
    folder: "Cooking",
    count: 65,
    langs: [0.4, 0.45, 0.15],
    tags: ["cooking", "cooking/recipe", "cooking/sichuan", "cooking/baking"],
    about:
      "Recipes (many Sichuan, from her mother), attempts and tweaks, a pantry list, where to buy ingredients in London, dinner party menus.",
    props: "serves, time",
  },
  {
    key: "tea",
    name: "Tea",
    folder: "Tea",
    count: 45,
    langs: [0.35, 0.5, 0.15],
    tags: ["tea", "tea/oolong", "tea/puer", "tea/green"],
    about:
      "Gongfu tea: tasting notes on specific teas, brewing parameters, teaware, shops, a tea trip in Fujian.",
    props: "origin, year, rating",
  },
  {
    key: "travel",
    name: "Travel",
    folder: "Travel",
    count: 60,
    langs: [0.6, 0.25, 0.15],
    tags: ["travel", "travel/japan", "travel/china", "travel/scotland", "travel/conference"],
    about:
      "Trips: Kyoto and Osaka, home to Chengdu, Fujian tea trip, Isle of Skye, conference trips (ICRA, CoRL), packing lists, itineraries, places to go back to.",
    extra: "Two or three notes about trip budgets and spending carry the tag money.",
  },
  {
    key: "books",
    name: "Books",
    folder: "Books",
    count: 60,
    langs: [0.6, 0.3, 0.1],
    tags: ["reading/books", "reading/fiction", "reading/non-fiction", "reading/chinese"],
    about:
      "Books read and to read, real books in English and Chinese (三体, 活着, Ishiguro, Ted Chiang, Le Guin, history, science), quotes, short reviews, a reading list.",
    props: "author, rating (1-5), status (reading|read|abandoned)",
  },
  {
    key: "chinese",
    name: "Chinese study",
    folder: "Chinese",
    count: 55,
    langs: [0.3, 0.5, 0.2],
    tags: ["language/chinese", "language/chinese/poems", "language/chinese/characters"],
    about:
      "Re-learning to write characters by hand, classical poems (唐诗), 成语, notes for teaching Sam Mandarin, tone drills, words she forgot.",
  },
  {
    key: "health",
    name: "Health and sleep",
    folder: "Health",
    count: 50,
    langs: [0.6, 0.25, 0.15],
    tags: ["health", "health/sleep", "health/injury", "health/diet"],
    about:
      "Sleep tracking, a knee injury from running, physio exercises, GP visits, vitamin D, caffeine experiments, stress.",
    extra: "Every note in this topic carries the tag health or a tag under health/.",
  },
  {
    key: "money",
    name: "Money",
    folder: "Money",
    count: 40,
    langs: [0.65, 0.2, 0.15],
    tags: ["money", "money/budget", "money/tax", "money/investing"],
    about:
      "Monthly budget, pension, ISA, self-assessment tax, sending money to her parents, rent, big purchases.",
    extra: "Every note in this topic carries the tag money or a tag under money/.",
  },
  {
    key: "running",
    name: "Running",
    folder: "Running",
    count: 50,
    langs: [0.7, 0.1, 0.2],
    tags: ["running", "running/training", "running/race"],
    about:
      "Half marathon training plan, run logs, routes in London, shoes, races (Hackney Half), pacing.",
    extra: "Two notes about the knee injury carry the tag health as well.",
  },
  {
    key: "photography",
    name: "Photography",
    folder: "Photography",
    count: 45,
    langs: [0.7, 0.15, 0.15],
    tags: ["photography", "photography/film", "photography/gear"],
    about:
      "Film rolls shot and developed, Fuji recipes, gear, photo walks, framing ideas, a zine idea.",
  },
  {
    key: "maths",
    name: "Maths notes",
    folder: "Maths",
    count: 45,
    langs: [0.7, 0.1, 0.2],
    tags: ["maths", "maths/probability", "maths/linear-algebra", "maths/optimisation"],
    about:
      "Concept notes she writes to understand things: KL divergence, ELBO, Jacobians, Lie groups for rotations, Kalman filter, convex optimisation. Uses LaTeX maths.",
  },
  {
    key: "code",
    name: "Programming and tools",
    folder: "Code",
    count: 55,
    langs: [0.8, 0.05, 0.15],
    tags: ["code", "code/python", "code/pytorch", "code/tools"],
    about:
      "Snippets and how-tos: PyTorch tricks, JAX, slurm, git, ROS 2, uv, tmux, debugging stories, shell one-liners. Uses code blocks.",
  },
  {
    key: "home",
    name: "Home",
    folder: "Home",
    count: 35,
    langs: [0.6, 0.25, 0.15],
    tags: ["home", "home/plants", "home/repairs"],
    about:
      "The flat in Hackney: plants on the balcony, repairs, the landlord, furniture, cleaning routines.",
  },
  {
    key: "music",
    name: "Guitar",
    folder: "Music",
    count: 35,
    langs: [0.75, 0.1, 0.15],
    tags: ["music", "music/guitar", "music/practice"],
    about: "Learning guitar: chords, practice logs, songs she is learning, a teacher's advice.",
  },
  {
    key: "films",
    name: "Films and TV",
    folder: "Films",
    count: 30,
    langs: [0.6, 0.3, 0.1],
    tags: ["films", "films/watchlist"],
    about:
      "Real films and series watched, short opinions, a watchlist, Chinese films with her parents.",
    props: "year, rating",
  },
  {
    key: "people",
    name: "People",
    folder: "People",
    count: 30,
    langs: [0.6, 0.25, 0.15],
    tags: ["people", "people/family", "people/friends"],
    about:
      "Notes on friends, family and colleagues: gift ideas, birthdays, what they are up to, things to remember to ask.",
  },
  {
    key: "ideas",
    name: "Ideas and writing",
    folder: "Ideas",
    count: 40,
    langs: [0.65, 0.2, 0.15],
    tags: ["idea", "writing", "writing/blog"],
    about:
      "Half-formed ideas, blog post drafts about research life, side-project ideas, questions to think about.",
  },
  {
    key: "cycling",
    name: "Cycling",
    folder: "Cycling",
    count: 30,
    langs: [0.75, 0.1, 0.15],
    tags: ["cycling", "cycling/routes", "cycling/bike"],
    about:
      "Commuting by bike, weekend rides to Epping Forest, bike maintenance, a ride to Brighton.",
  },
  {
    key: "go",
    name: "Go",
    folder: "Go",
    count: 30,
    langs: [0.4, 0.45, 0.15],
    tags: ["go", "go/joseki", "go/games"],
    about:
      "Playing Go (围棋): game reviews, joseki, life-and-death problems, the London Go club, AlphaGo.",
  },
  {
    key: "inbox",
    name: "Inbox and clippings",
    folder: "Inbox",
    count: 30,
    langs: [0.7, 0.15, 0.15],
    tags: ["inbox", "clip"],
    about:
      "Unsorted quick captures and clipped web articles with a source URL, not yet filed. Some very short.",
    props: "source (URL), clipped (date)",
  },
];

/** The Private folder: notes private by where they are, whatever their tags. */
export const PRIVATE_TOPIC: Topic = {
  key: "private",
  name: "Private",
  folder: "Private",
  count: 40,
  langs: [0.5, 0.35, 0.15],
  tags: ["journal", "journal/feelings", "people/family"],
  about:
    "Private journal entries, worries about her career and visa, therapy session notes, a hard conversation with Sam, her grandmother's illness, a salary negotiation, letters she will not send.",
};

export const DAILY = {
  count: 120,
  /** The last daily note; the first is chosen so that 120 notes fall in about 140 days. */
  last: "2026-10-07",
  span: 140,
  langs: [0.55, 0.3, 0.15] as [number, number, number],
};

export const PRIVATE_TAGS = ["health", "money"];
