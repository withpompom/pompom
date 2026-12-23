// Word lists for generated vaults. Written for this project, so no licence question arises.

export const EN_WORDS = (
  "model world robot arm grasp policy plan latent state action reward value horizon rollout " +
  "sensor camera motor joint gripper friction torque signal noise filter kernel layer token " +
  "attention memory buffer replay batch epoch gradient loss error drift bias variance sample " +
  "dataset label image frame video pixel depth point cloud mesh scene object surface contact " +
  "physics simulator engine render shader light shadow texture material weight mass inertia " +
  "speed latency budget index search query ranking result snippet phrase title heading tag " +
  "folder vault note link backlink graph cluster topic summary draft review proposal history " +
  "garden library archive inbox daily journal reading writing thinking question answer source " +
  "kettle teapot leaf cup water steam morning evening river bridge harbour island mountain " +
  "forest meadow orchard lantern candle window door stair attic cellar kitchen market bakery " +
  "bread butter honey pepper ginger garlic onion lemon orange apple pear plum cherry walnut " +
  "train station platform ticket journey map compass route border city village street corner " +
  "paper pencil notebook margin ink chapter page letter word sentence paragraph story poem " +
  "careful quick slow bright quiet heavy light warm cold early late simple tidy rough smooth " +
  "learn predict measure compare estimate collect clean segment encode decode train evaluate " +
  "build test ship fix break bend fold open close carry lift drop pour stir taste notice"
).split(" ");

export const ZH_WORDS = (
  "模型 世界 机器人 机械臂 抓取 策略 规划 状态 动作 奖励 价值 时域 传感器 相机 电机 关节 " +
  "摩擦 力矩 信号 噪声 注意力 记忆 数据 样本 标签 图像 视频 像素 深度 点云 场景 物体 表面 " +
  "物理 仿真 引擎 渲染 光照 材质 质量 速度 延迟 索引 搜索 排序 结果 标题 标签 文件夹 笔记 " +
  "链接 反向链接 图谱 主题 摘要 草稿 审阅 历史 花园 图书馆 档案 收件箱 日记 阅读 写作 思考 " +
  "问题 答案 来源 茶壶 茶叶 杯子 热水 早晨 傍晚 河流 桥梁 港口 岛屿 山峰 森林 草地 果园 " +
  "灯笼 蜡烛 窗户 楼梯 厨房 市场 面包 蜂蜜 生姜 柠檬 苹果 樱桃 核桃 火车 车站 车票 旅行 " +
  "地图 城市 村庄 街道 纸张 铅笔 笔记本 墨水 章节 句子 段落 故事 诗歌 仔细 安静 温暖 简单 " +
  "学习 预测 测量 比较 估计 收集 清洗 编码 训练 评估 构建 测试 修复 打开 关闭 品尝 注意"
).split(" ");

export const TAG_ROOTS = [
  "research",
  "robotics",
  "cooking",
  "travel",
  "reading",
  "project",
  "研究",
  "生活",
];

const SYLLABLES = (
  "ba be bi bo bu ca ce ci co cu da de di do du fa fe fi fo ga ge go ha he hi ho la le li lo lu " +
  "ma me mi mo mu na ne ni no nu pa pe pi po ra re ri ro ru sa se si so ta te ti to tu va ve vi " +
  "wa we wo za ze zo an en in on ar er or ing ent ion str pl tr ch sh th ous ful ly al"
).split(" ");
const HANZI =
  "的一是了我不人在他有这个上们来到时大地为子中你说生国年着就那和要她出也得里后自以会家可下而过天去能对小多然于心学么之都好看起发当没成只如事把还用第样道想作种开美总从无情己面最女但现前些所同日手又行意动方期它头经长儿回位分爱老因很给名法间斯知世什两次使身者被高已亲其进此话常与活正感见明问力理尔点文几定本公特做外孩相西果走将月十实向声车全信重三机工物气每并别真打太新比才便夫再书部水像眼等体却加电主界门利海受听表德少克代员许先口由死安写性马光白或住难望教命花结乐色更拉东神记处让母父应直字场平报友关放至张认接告入笑内英军候民岁往何度山觉路带万男边风解叫任金快原吃妈变通师立象数四失满战远格士音轻目条呢病始达深完今提求清王化空业思切怎非找片罗钱吗语元喜曾离飞科言干流欢约各即指合反题必该论交终林请医晚制球决传画保读运及则房早院量苦火布品近坐产答星精视五连司巴奇管类未朋且婚台夜青北队久乎越观落尽形影红爸百令周吧识步希亚术留市半热送兴造谈容极随演收首根讲整式取照办强石古华拿计您装似足双妻尼转诉米称丽客南领节衣站黑刻统断福城故历惊脸选包紧争另建维绝树系伤示愿持千史谁准联妇纪基买志静阿诗独复痛消社算".split(
    "",
  );

/**
 * A larger vocabulary for body text, made from syllables and common characters with a fixed seed,
 * so word frequencies follow a long tail as in real writing. The curated lists above come first,
 * so they stay the most common words.
 */
export function longTailVocabulary(random: { int(min: number, max: number): number }): {
  en: string[];
  zh: string[];
} {
  const en = new Set(EN_WORDS);
  while (en.size < 30_000) {
    let w = "";
    for (let n = random.int(2, 4); n > 0; n--) w += SYLLABLES[random.int(0, SYLLABLES.length - 1)];
    en.add(w);
  }
  const zh = new Set(ZH_WORDS);
  while (zh.size < 8_000) {
    let w = "";
    for (let n = random.int(2, 3); n > 0; n--) w += HANZI[random.int(0, HANZI.length - 1)];
    zh.add(w);
  }
  return { en: [...en], zh: [...zh] };
}
