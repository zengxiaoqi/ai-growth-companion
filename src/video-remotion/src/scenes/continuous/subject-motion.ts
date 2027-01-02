/**
 * 主体真动（纯函数，确定性）：独立抠图主体层的运动方式解析与逐帧姿态。
 *
 * 背景（2027-01-02 用户确认）：融合样片证明「写实底图 + 照片级抠图主体
 * 五腕变形爬行 / 扇贝开合跳游」达标，用户要求主体本身真正动（不只是镜头
 * 移动），且管线必须通用（换主题也能生成类似效果）。这里把样片的变形
 * 思路抽象成与主题无关的运动原语：
 *
 * - 运动方式按主体标签 + 本幕语境（标题/旁白）解析，不按主题名硬编码：
 *   飞行（蜂/鸟/蝶…）、游动（鱼/蝌蚪…）、爬行（海星/蜗牛/蚁…）、
 *   跳跃（蛙/兔…）、形态变化（蝌蚪→青蛙等多阶段交叉淡化+生长）、
 *   喷发（火山等非生物：本体脉动+粒子喷泉+烟柱）、漂浮（兜底）。
 * - 每种方式都是「位移路径 + 本体变形」两部分：只有位移没有变形就是
 *   贴纸平移（用户已否决的观感）；变形用 squash-stretch / skew / 银行
 *   转向 / 落地压扁等 2D 仿射近似样片的像素级 warp，诚实边界：不是
 *   三维关节动画，翅膀/尾巴不会独立摆动，靠整身形变读出动作。
 * - 全部确定性：只依赖 t / progress / index，不用 Math.random / Date.now，
 *   同一输入逐帧可复现（与 shot-plan.ts 同一约定）。
 */

export type SubjectMotionKind =
  | "fly"
  | "swim"
  | "crawl"
  | "hop"
  | "morph"
  | "erupt"
  | "float";

export const SUBJECT_MOTION_KINDS: SubjectMotionKind[] = [
  "fly",
  "swim",
  "crawl",
  "hop",
  "morph",
  "erupt",
  "float",
];

export function isSubjectMotionKind(
  value: unknown,
): value is SubjectMotionKind {
  return (
    typeof value === "string" &&
    (SUBJECT_MOTION_KINDS as string[]).includes(value)
  );
}

/**
 * 运动方式词表。匹配的是「主体怎么动」的通用语义，不是主题白名单：
 * 新主题只要标签里带这些生物/动作词就能落到对应原语；都落不中走 float
 * （漂浮+位移），不会崩、不会静止。顺序即优先级：喷发（非生物）与
 * 形态变化先于飞行/游动，避免「蝌蚪变青蛙」被游动吃掉。
 */
const ERUPT_HINTS = [
  "火山", "喷发", "岩浆", "熔岩", "volcano", "erupt", "lava", "geyser",
  "喷泉", "间歇泉",
];
const MORPH_SUBJECT_HINTS = [
  "蝌蚪", "毛毛虫", "蚕宝宝", "蛹", "tadpole", "caterpillar", "pupa",
];
const MORPH_CONTEXT_HINTS = [
  "变成", "变大", "长大", "成长", "化蝶", "蜕变", " metamorph", "grow into",
];
const FLY_HINTS = [
  "蜜蜂", "蜂", "蝴蝶", "蝶", "蜻蜓", "小鸟", "鸟", "燕子", "麻雀",
  "瓢虫", "萤火虫", "飞", "bee", "butterfly", "dragonfly", "bird",
  "ladybug", "firefly",
];
const SWIM_HINTS = [
  "鱼", "鲸", "海豚", "鲨", "章鱼", "水母", "蝌蚪", "游", "fish",
  "whale", "dolphin", "shark", "octopus", "jellyfish", "tadpole",
];
const HOP_HINTS = [
  "青蛙", "蛙", "兔", "袋鼠", "蚱蜢", "蟋蟀", "跳", "frog", "rabbit",
  "kangaroo", "grasshopper",
];
const CRAWL_HINTS = [
  "海星", "蜗牛", "蚂蚁", "蚁", "蛇", "乌龟", "龟", "螃蟹", "蟹",
  "毛毛虫", "爬", "starfish", "snail", "ant", "snake", "turtle", "crab",
];

const includesAny = (text: string, hints: string[]) =>
  hints.some((hint) => text.includes(hint));

/**
 * 解析单个主体的运动方式。
 * @param label 主体标签（characterAssets 的键或 items[].label）
 * @param contextText 本幕标题+旁白：形态变化要靠语境（蝌蚪单独出现是游，
 *   「蝌蚪变青蛙」才是 morph）；显式 hint（slide.subjectMotion）优先于词表。
 */
export function resolveSubjectMotionKind(
  label: string,
  contextText = "",
  explicitHint?: string | null,
): SubjectMotionKind {
  if (isSubjectMotionKind(explicitHint)) return explicitHint;
  const name = (label || "").toLowerCase();
  const context = (contextText || "").toLowerCase();
  if (includesAny(name, ERUPT_HINTS)) return "erupt";
  if (
    includesAny(name, MORPH_SUBJECT_HINTS) &&
    includesAny(context, MORPH_CONTEXT_HINTS)
  ) {
    return "morph";
  }
  if (includesAny(name, FLY_HINTS)) return "fly";
  if (includesAny(name, SWIM_HINTS)) return "swim";
  if (includesAny(name, HOP_HINTS)) return "hop";
  if (includesAny(name, CRAWL_HINTS)) return "crawl";
  // 标签本身不带动作语义时，再看语境里的动作词（旁白在讲它怎么动）。
  if (includesAny(context, ERUPT_HINTS)) return "erupt";
  if (includesAny(context, ["飞来飞去", "飞翔", "采蜜"])) return "fly";
  if (includesAny(context, ["游来游去", "游泳", "游动"])) return "swim";
  if (includesAny(context, ["跳来跳去", "蹦跳"])) return "hop";
  if (includesAny(context, ["爬来爬去", "爬行", "慢慢爬"])) return "crawl";
  return "float";
}

/** 本幕是否形态变化课：语境有变化词且至少两个阶段主体。 */
export function isMorphScene(
  labels: string[],
  contextText = "",
  explicitHint?: string | null,
): boolean {
  if (explicitHint === "morph") return labels.length >= 2;
  if (labels.length < 2) return false;
  const context = (contextText || "").toLowerCase();
  return (
    includesAny(context, MORPH_CONTEXT_HINTS) &&
    labels.some((label) =>
      includesAny((label || "").toLowerCase(), MORPH_SUBJECT_HINTS),
    )
  );
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smoothstep = (v: number) => {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
};

export type SubjectPose = {
  /** 相对锚点的水平偏移，画面宽比例 */
  xRatio: number;
  /** 相对锚点的垂直偏移，画面高比例（负 = 上） */
  yRatio: number;
  rotateDeg: number;
  /** 含朝向翻转（负值 = 镜像） */
  scaleX: number;
  scaleY: number;
  skewXDeg: number;
};

/**
 * 逐帧姿态。t 为本幕秒数，progress 为本幕进度 0–1，index 为主体序号
 * （相位错开，避免多个主体整齐划一）。锚点/尺寸由组件按 kind 定，
 * 这里只给相对运动，方便单测断言「主体本身在动」。
 */
export function subjectPoseAt(
  kind: SubjectMotionKind,
  t: number,
  progress: number,
  index = 0,
): SubjectPose {
  const p = clamp01(progress);
  const ph = index * 1.7;
  switch (kind) {
    case "fly": {
      // 在花间来回巡飞：水平正弦巡航 + 垂直小幅起伏；转向时 scaleX 过零
      // 压扁（读作掉头），银行倾斜跟水平速度；翅膀扇动用快速纵向压扁近似。
      const cruise = Math.sin(t * 0.62 + ph);
      const velocity = Math.cos(t * 0.62 + ph);
      const facing = Math.tanh(velocity * 2.6);
      const flap = Math.abs(Math.sin(t * 13 + ph));
      return {
        xRatio: cruise * 0.24,
        yRatio: Math.sin(t * 1.35 + ph) * 0.055 - Math.abs(cruise) * 0.02,
        rotateDeg: velocity * 14 + Math.sin(t * 2.2 + ph) * 3,
        scaleX: (0.35 + 0.65 * Math.abs(facing)) * Math.sign(facing || 1),
        scaleY: 1 - flap * 0.13,
        skewXDeg: velocity * 4,
      };
    }
    case "swim": {
      // 单调游过画面 + 脊柱弯曲（skew 与转角同频错相）+ 上下 undulation。
      const wag = Math.sin(t * 3.1 + ph);
      return {
        xRatio: (smoothstep(p) - 0.5) * 0.34,
        yRatio: Math.sin(t * 1.9 + ph) * 0.035,
        rotateDeg: wag * 5,
        scaleX: 1 + Math.sin(t * 3.1 + ph - 0.7) * 0.045,
        scaleY: 1 - Math.sin(t * 3.1 + ph - 0.7) * 0.03,
        skewXDeg: wag * 7,
      };
    }
    case "crawl": {
      // 蠕动爬行：位移带步进涌动（不是匀速平移），身体周期性拉长/缩短，
      // 拉长时压扁、缩短时隆起——样片海星五腕迈步的整身近似。
      const step = Math.sin(t * 3.4 + ph);
      const surge = smoothstep(p) + Math.sin(p * Math.PI * 14 + ph) * 0.008;
      return {
        xRatio: (surge - 0.5) * 0.36,
        yRatio: -Math.max(0, step) * 0.008,
        rotateDeg: Math.sin(t * 1.7 + ph) * 2.2,
        scaleX: 1 + step * 0.085,
        scaleY: 1 - step * 0.065,
        skewXDeg: Math.sin(t * 3.4 + ph - 0.9) * 3,
      };
    }
    case "hop": {
      // 跳跃：0.95s 一跳，抛物线腾空 + 落地压扁 + 腾空拉伸，水平在腾空段推进。
      const cycle = 0.95;
      const phase = ((t + index * 0.31) % cycle) / cycle;
      const airborne = Math.sin(Math.PI * phase);
      const grounded = phase < 0.14 || phase > 0.86;
      const squash = grounded ? 0.8 : 1 + airborne * 0.09;
      return {
        xRatio: (smoothstep(p) - 0.5) * 0.32,
        yRatio: -airborne * 0.17,
        rotateDeg: Math.cos(Math.PI * phase) * -9,
        scaleX: grounded ? 1.14 : 1 - airborne * 0.05,
        scaleY: squash,
        skewXDeg: 0,
      };
    }
    case "morph": {
      // 单阶段兜底（多阶段交叉淡化在组件层用 morphStageAt）：生长放大+呼吸。
      const grow = 0.72 + smoothstep(p) * 0.43;
      return {
        xRatio: Math.sin(t * 1.6 + ph) * 0.03,
        yRatio: Math.sin(t * 2.0 + ph) * 0.025 - smoothstep(p) * 0.03,
        rotateDeg: Math.sin(t * 1.8 + ph) * 4,
        scaleX: grow * (1 + Math.sin(t * 3.0 + ph) * 0.03),
        scaleY: grow * (1 - Math.sin(t * 3.0 + ph) * 0.025),
        skewXDeg: Math.sin(t * 3.0 + ph) * (7 - smoothstep(p) * 3),
      };
    }
    case "erupt": {
      // 非生物本体：锚定不动但持续脉动+微震，真正的「动」由喷发粒子层
      // （eruptionParticlesAt）承担；本体若平移反而假。
      return {
        xRatio: Math.sin(t * 27 + ph) * 0.0016,
        yRatio: Math.sin(t * 2.1 + ph) * 0.004,
        rotateDeg: Math.sin(t * 1.3 + ph) * 0.6,
        scaleX: 1 + Math.sin(t * 2.1 + ph) * 0.018,
        scaleY: 1 + Math.sin(t * 2.1 + ph + 0.8) * 0.026,
        skewXDeg: 0,
      };
    }
    case "float":
    default: {
      return {
        xRatio: (smoothstep(p) - 0.5) * 0.2,
        yRatio: Math.sin(t * 1.8 + ph) * 0.03,
        rotateDeg: Math.sin(t * 1.3 + ph) * 3,
        scaleX: 1 + Math.sin(t * 2.2 + ph) * 0.02,
        scaleY: 1 - Math.sin(t * 2.2 + ph) * 0.02,
        skewXDeg: Math.sin(t * 1.6 + ph) * 2,
      };
    }
  }
}

/**
 * 形态变化多阶段：progress 均分到各阶段，相邻阶段在窗口内交叉淡化，
 * 新阶段从小长大、旧阶段缩小退场。返回每阶段 {opacity, scale}。
 */
export function morphStageAt(
  progress: number,
  stageCount: number,
): Array<{ opacity: number; scale: number }> {
  const count = Math.max(1, Math.floor(stageCount));
  if (count === 1) return [{ opacity: 1, scale: 1 }];
  const p = clamp01(progress);
  // 阶段中心均匀分布，首尾阶段各占一头。
  return Array.from({ length: count }, (_, i) => {
    const center = count === 1 ? 0.5 : i / (count - 1);
    const halfWindow = 0.5 / (count - 1);
    const distance = Math.abs(p - center) / halfWindow; // 0=中心 1=交界
    const opacity = clamp01(1.25 - distance * 0.95);
    // 新阶段（靠后）入场时偏小、长到全尺寸；旧阶段退场时略缩。
    const scale =
      p < center
        ? 0.62 + smoothstep(1 - distance) * 0.38
        : 1 - smoothstep(distance) * 0.18;
    return { opacity, scale };
  });
}

export type EruptionParticle = {
  /** 相对喷口的偏移，画面宽/高比例 */
  xRatio: number;
  yRatio: number;
  /** 粒子半径，画面高比例 */
  radiusRatio: number;
  opacity: number;
  kind: "lava" | "smoke";
};

/** 确定性伪随机（与 shot-plan.seededUnit 同法，此处自带避免循环依赖）。 */
function seeded(seed: number): number {
  let x = Math.floor(Math.abs(seed)) + 1;
  x = (x * 1103515245 + 12345) % 2147483648;
  x = (x * 1103515245 + 12345) % 2147483648;
  return x / 2147483648;
}

/**
 * 喷发粒子：熔岩弹按抛物线从喷口喷出落下，烟柱上升扩散变淡。
 * 全部由 t 决定（粒子 i 的生命周期循环），无随机状态。
 */
export function eruptionParticlesAt(
  t: number,
  seed = 0,
): EruptionParticle[] {
  const particles: EruptionParticle[] = [];
  const lavaCount = 42;
  for (let i = 0; i < lavaCount; i += 1) {
    const life = 1.15 + seeded(seed + i * 13) * 0.9; // 秒
    const age = ((t + seeded(seed + i * 29) * life) % life) / life; // 0–1
    const vx = (seeded(seed + i * 7) - 0.5) * 0.24; // 画面宽/生命周期
    const vy = 1.0 + seeded(seed + i * 11) * 0.55; // 抛物线系数，峰值约 vy*0.27 画面高
    particles.push({
      xRatio: vx * age,
      yRatio: -(vy * age - vy * 0.92 * age * age),
      radiusRatio: 0.0035 + seeded(seed + i * 17) * 0.0075,
      opacity: age < 0.08 ? age / 0.08 : 1 - smoothstep((age - 0.55) / 0.45),
      kind: "lava",
    });
  }
  const smokeCount = 16;
  for (let i = 0; i < smokeCount; i += 1) {
    const life = 3.4 + seeded(seed + 500 + i * 13) * 2.2;
    const age = ((t + seeded(seed + 500 + i * 29) * life) % life) / life;
    particles.push({
      xRatio:
        (seeded(seed + 500 + i * 7) - 0.5) * 0.05 +
        age * 0.055 +
        Math.sin(t * 0.7 + i * 2.1) * 0.012,
      yRatio: -age * 0.42,
      radiusRatio: 0.028 + age * 0.075,
      opacity: 0.46 * (age < 0.15 ? age / 0.15 : 1 - smoothstep((age - 0.5) / 0.5)),
      kind: "smoke",
    });
  }
  return particles;
}

/** 每种运动的锚点（画面比例）与主角尺寸（画面高比例）。 */
export const SUBJECT_ANCHORS: Record<
  SubjectMotionKind,
  { x: number; y: number; sizeRatio: number }
> = {
  fly: { x: 0.5, y: 0.42, sizeRatio: 0.46 },
  swim: { x: 0.5, y: 0.52, sizeRatio: 0.5 },
  crawl: { x: 0.5, y: 0.68, sizeRatio: 0.52 },
  hop: { x: 0.5, y: 0.66, sizeRatio: 0.5 },
  morph: { x: 0.5, y: 0.58, sizeRatio: 0.62 },
  erupt: { x: 0.5, y: 0.66, sizeRatio: 0.92 },
  float: { x: 0.5, y: 0.58, sizeRatio: 0.56 },
};
