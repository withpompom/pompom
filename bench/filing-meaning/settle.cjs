// Settles the two labellers' sets into one (docs/filing-meaning-plan.md, section 4), by written rules:
// the same set, taken; overlapping sets, their union (each note was judged a right home by one
// labeller and the other agreed on part); otherwise Claude's reading below, each by its id, where a
// note is kept only when its subject is the passage's own subject, not only the same area.
const fs = require("node:fs");
const m = (f) => new Map(JSON.parse(fs.readFileSync(f)).map((x) => [x.id, x.labels]));
// Each labelling of the 700 more was done in two halves, by separate agents of the same brief.
// The 2,000 more (H to O, 14 November 2026) in six parts the same way; their disagreements settled
// by Claude (an Opus agent given this rule, the writers' intentions unseen) in settled-3.json.
const join = (...fs) => new Map(fs.flatMap((f) => [...m(f)]));
const a = join("labels-1.json", "labels-1-2a.json", "labels-1-2b.json", "labels-1-3a.json", "labels-1-3b.json", "labels-1-3c.json", "labels-1-3d.json", "labels-1-3e.json", "labels-1-3f.json");
const b = join("labels-2.json", "labels-2-2a.json", "labels-2-2b.json", "labels-2-3a.json", "labels-2-3b.json", "labels-2-3c.json", "labels-2-3d.json", "labels-2-3e.json", "labels-2-3f.json");
const SETTLED3 = new Map(JSON.parse(fs.readFileSync("settled-3.json")).map((x) => [x.id, x.labels]));
const SETTLED = {
  A001: ["Projects/Gripper/Slip detection idea.md"],
  A005: ["Research/Robot learning/Success rate is not enough.md"],
  A010: ["Projects/Gripper/Degassing without a chamber.md", "Projects/Gripper/Silicone casting recipe.md", "Projects/Gripper/浇注失败记录.md"],
  A025: ["Home/洗衣机异响.md"],
  A027: ["Projects/Gripper/Pump noise.md", "Projects/Gripper/气泵选型.md"],
  A028: ["Research/World models/KL balancing.md"],
  A031: ["Projects/Gripper/Mould release.md", "Projects/Gripper/浇注失败记录.md"],
  A033: [],
  A034: ["Home/Tenancy renewal.md"],
  A037: ["Books/Braiding Sweetgrass.md"],
  A040: ["Code/实验记录 workflow.md"],
  A041: ["Work/Lab/Robotics course plan 2025.md"],
  A044: ["Projects/Gripper/Bend angle model.md", "Projects/Gripper/液态金属 strain sensor.md"],
  A048: ["Projects/Gripper/Finger geometry sketch.md"],
  A057: ["Maths/Rodrigues formula.md", "Maths/Matrix exponential.md", "Maths/Lie groups for rotations.md"],
  A058: ["Research/Robot learning/Spacemouse vs VR teleop.md", "Research/Robot learning/Teleop data collection setup.md"],
  A059: [],
  A062: ["Ideas/Negative results.md"],
  A068: ["Papers/Fin Ray gripper.md"],
  A069: ["Code/bf16 vs fp16.md", "Code/loss is NaN.md"],
  A076: ["Projects/Gripper/Pump noise.md"],
  A081: ["Research/Robot learning/Domain randomisation.md"],
  A082: ["Code/实验记录 workflow.md"],
  A083: [],
  A085: [],
  A086: ["Research/Robot learning/teleop 手感.md"],
  A099: ["Ideas/Tea timer.md"],
  B015: ["Music/Fingertip calluses.md"],
  B019: ["Cooking/Rice cooker ratio.md"],
  B034: ["Cycling/Brake pads.md", "Cycling/Bike service schedule.md"],
  B040: ["Photography/Strap and bag.md"],
  B051: [],
  B054: ["Ideas/Half marathon as research metaphor.md"],
  B057: ["Travel/Gifts for parents.md"],
  B062: ["Photography/成都老照片.md"],
  B070: ["Money/Council tax.md"],
  B075: ["Health/Health admin.md"],
  B079: ["Home/洗衣机异响.md", "Home/Landlord emails.md"],
  B082: ["People/周日电话.md"],
  B089: ["Private/Chengdu 的雨.md"],
  B099: ["Health/Why do I wake at 4am.md", "Health/半夜醒来的处理办法.md", "Private/失眠记录.md"],
  C005: ["Home/Bookshelf build.md"],
  C010: ["Money/Half marathon costs.md", "Running/Hackney Half.md"],
  C014: ["Travel/Isle of Skye.md"],
  C016: ["Home/绿萝黄叶.md"],
  C019: ["People/爸爸的膝盖.md"],
  C023: ["Health/Why do I wake at 4am.md", "Private/3am again.md", "Private/失眠记录.md", "Health/半夜醒来的处理办法.md"],
  C027: ["People/Priya baby gift.md"],
  C032: ["Travel/Poster tube on planes.md"],
  C036: [],
  C039: ["People/Priya.md"],
  C041: ["Ideas/Failure log.md"],
  C042: ["Research/World models/Workshop or wait.md"],
  C043: [],
  C045: ["Cooking/Leftover rice rules.md"],
  C048: ["Money/Big purchases 2025.md"],
  C049: ["Papers/Soft grippers review 软体抓手.md"],
  C050: ["People/成都老同学.md"],
  C054: ["Travel/Gifts for parents.md"],
  C056: [],
  C060: ["Projects/Gripper/Slip detection idea.md"],
  C061: ["Home/Desk setup.md", "Health/Lab chair 腰疼.md"],
  // The 700 more (D to G, 14 November 2026), settled by the same rule.
  D004: [],
  D012: [],
  D018: ["Ideas/想家.md"],
  D019: [],
  D020: [],
  D027: [],
  D038: [],
  D051: [],
  D080: [],
  D091: ["Maths/KKT conditions.md"],
  D097: ["Ideas/Sam Mandarin flashcards.md"],
  D098: [],
  D101: ["Research/World models/Why does rollout drift.md"],
  D106: [],
  D108: [],
  D109: ["Research/Robot learning/recording 命名.md"],
  D127: [],
  D151: ["Papers/Classifier-free guidance.md"],
  D173: [],
  E017: [],
  E038: [],
  E049: [],
  E095: [],
  E107: ["Health/Screens off at 10.md"],
  E138: ["Go/围棋与书法.md"],
  E142: ["Go/Game review vs Daniel.md"],
  E171: ["Films/让子弹飞.md"],
  E175: [],
  F073: ["Cooking/Pixian doubanjiang.md"],
  F074: ["Running/Weekly mileage.md"],
  F085: [],
  F099: [],
  G006: [],
  G033: ["Chinese/钢笔和毛笔.md"],
  G038: [],
  G049: [],
  G053: ["Money/Subscriptions audit.md"],
  G057: ["Travel/爸妈家的早饭.md"],
  G082: [],
  G083: [],
  G084: ["Travel/Wuyi rock tea notes.md"],
  G085: [],
  G088: [],
  G096: ["People/小雨.md"],
  G115: [],
  G120: ["Home/Upstairs neighbours.md"],
  G126: [],
  G131: ["People/Tom thesis worries.md"],
  G137: ["Money/Subscriptions audit.md"],
  G143: ["Home/Upstairs neighbours.md"],
  G145: ["Private/奶奶的手.md"],
  G159: ["Money/Subscriptions audit.md"],
};
let all = [];
for (const k of ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O"]) all = all.concat(JSON.parse(fs.readFileSync(`written-${k}.json`)));
const n = { same: 0, union: 0, settled: 0 };
const out = all.map((x) => {
  const l1 = a.get(x.id), l2 = b.get(x.id);
  const s2 = new Set(l2);
  let labels;
  if (l1.length === l2.length && l1.every((y) => s2.has(y))) { labels = l1; n.same++; }
  else if (l1.some((y) => s2.has(y))) { labels = [...new Set([...l1, ...l2])]; n.union++; }
  else { labels = SETTLED[x.id] ?? SETTLED3.get(x.id); n.settled++; if (!labels) throw new Error(`unsettled ${x.id}`); }
  for (const p of labels) if (!fs.existsSync(`../../fixtures/realistic-vault/${p}`)) throw new Error(`no note ${p}`);
  return { id: x.id, lang: x.lang, text: x.text, labels };
});
fs.writeFileSync("cases.json", JSON.stringify(out, null, 1));
const homes = out.filter((x) => x.labels.length).length;
console.log(n, "homes", homes, "nowhere", out.length - homes);
