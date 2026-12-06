/**
 * 姿态中枢：与渲染器无关的动作解算
 *
 * 这个文件是"角色怎么动"的唯一真源。它只输出关节目标点，不碰任何渲染 API：
 *  - 3D 舞台（three/ThreeActionStage.tsx）把目标点映射到圆柱与四元数；
 *  - 2D 角色（character/Puppet2D.tsx）把目标点投影到 SVG 分片；
 *  - 以后要加渲染器，只写投影，不写动作。
 *
 * 坐标系（两个渲染器共用，2D 只取 x/y 并翻转 y）：
 *  - 原点在髋部中心，y 向上，单位是"角色高度"的归一化世界单位；
 *  - 站立时髋部在 y=0.66，脚底约 -0.64；
 *  - z 只影响景深与遮挡顺序，2D 用它做左右/前后的小幅错位。
 *
 * 为什么动作写死在代码里、而参数开放给模型：
 * pose() 每帧都要算、必须确定、出错必须可降级——这类东西交给模型现算，
 * 换来的是不确定的渲染结果和静默失败。模型该做的是选原语、给参数、给关键帧，
 * 那是"编排"；这里提供的是"运动学词汇表"。
 *
 * 词汇表分两类（边界见 motion-clips.ts 顶部）：
 *   - **数据式**：只动自己身体的原地动作（挥手 / 拍手 / 鞠躬…）写在
 *     motion-clips.ts 的关键帧表里，本文件只提供插值器 `poseFromClip`；
 *   - **函数式**：需要周期（呼吸、步频）或世界锚（梯子横档、滑面、球）的
 *     动作留在这里。只有这一类才是"新增原语 = 加一个函数"。
 */

import { MOTION_CLIPS, type Keyframe, type MotionClip, type PoseDelta } from './motion-clips';

export type Tri = [number, number, number];

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (t: number) => t * t * (3 - 2 * t);

/** 角色尺寸（局部坐标，原点在髋部中心） */
export const SPEC = {
  hipY: 0,
  torsoR: 0.3,
  shoulder: [0.28, 0.42, 0.02] as Tri,
  hipJoint: [0.14, -0.12, 0] as Tri,
  /** 手臂/腿的最大伸展（站姿距离约 0.45 / 0.50，留一点余量，否则会被钳制） */
  armLen: 0.54,
  legLen: 0.52,
  headY: 0.72,
  headR: 0.29,
  /** 站立时髋部离地高度：脚底 -0.64 + 0.02 间隙 */
  standHipY: 0.66,
};

/**
 * 角色尺度基线：**布景尺寸的唯一来源**。
 *
 * 为什么布景要由角色导出，而不是各写一套数字：
 *   - 梯子曾经 2D 宽 0.92、3D 宽 0.56（railHalf 0.46 vs 0.28），同一个"梯子"
 *     两种宽度，因为两组数字各自凭手感定的；
 *   - 0.92 是角色身宽的 1.5 倍，画出来不是梯子而是一面格子墙——这是"比例
 *     脱离了主体"的典型症状，只调一个常量解决不了：下次改角色体型又会错。
 *
 * 所以布景只允许使用这里的量（身宽、肩宽、身高等）作为单位。规则写在
 * setpiece.ts 顶部，并由 stage-layout.spec.ts 的比例守卫自动检查。
 */
export const ACTOR = {
  /** 躯干外缘宽度（椭圆长轴的两倍） */
  bodyWidth: SPEC.torsoR * 2,
  /** 双肩关节间距 */
  shoulderWidth: SPEC.shoulder[0] * 2,
  /** 站立总高（脚底 0.02 → 头顶） */
  standHeight: SPEC.standHipY + SPEC.headY + SPEC.headR,
  /**
   * 攀爬时的双手横向间距。
   * 手要落在立杆**内侧**，所以梯子宽度由它反推，而不是反过来给梯子定一个
   * 好看的数字再把手摆上去——那样手会漂在杆外。
   */
  gripWidth: SPEC.torsoR * 2 * 1.1,
} as const;

/**
 * 攀爬动作的两个关键高度（相对髋部，向上为正）。
 *
 * 布景要用它们算"梯子该比角色高出多少"，动作要用它们摆手的位置——
 * 同一个数只写一份，否则"手够得着"和"梯子够长"会各自漂移，
 * 表现就是爬到顶手悬在半空。
 */
export const CLIMB = {
  /** 抓握点的最高处（离髋部） */
  gripY: 0.88,
  /** 换手时的收手高度 */
  reachY: 0.46,
  /** 一阶的高度。梯子横档间距必须等于它，手脚才会正好落在横档上 */
  step: 0.21,
} as const;

/** 球半径（注册表是权威值，这里只给渲染兜底） */
export const BALL_RADIUS = 0.26;

/**
 * 坐滑梯时髋部沿滑面法线抬起的距离（躯干底 -0.28 刚好压在滑面上）。
 * 布景注册表要算"坐在平台上的角色头顶有多高"，必须用同一个数，
 * 所以从这里导出，不在 setpiece.ts 里另抄一份。
 */
export const SLIDE_SEAT_LIFT = 0.27;

/** 角色造型参数：两个渲染器共用同一份，造型改一次两边一起变 */
export type ActorRig = {
  fur: string;
  belly: string;
  ears: 'round' | 'long' | 'pointy' | 'flap' | 'none';
  tail: 'stub' | 'long' | 'bushy';
  scale: number;
  /**
   * 面部特征：耳形/尾形不足以区分物种时（熊/猴/熊猫/虎/狮的耳朵都是 round），
   * 靠它画出"这是谁"。plain=口鼻即可，mask=浅色心形脸罩（猴），eyepatch=黑眼圈（熊猫），
   * stripes=额头条纹（虎），mane=鬃毛（狮）。缺省按 plain。
   */
  face?: 'plain' | 'mask' | 'eyepatch' | 'stripes' | 'mane' | 'antlers' | 'horns';
  /** 耳朵单独着色（熊猫黑耳）；缺省与 fur 相同 */
  earColor?: string;
};

export type Pose = {
  root: Tri;
  /** 躯干倾角（弧度），正数为前倾 */
  rotZ: number;
  /** 朝向：0 正对镜头，±π 背对；2D 用它决定左右翻转 */
  rotY: number;
  /** 以下四点都是相对髋部的局部坐标 */
  handL: Tri;
  handR: Tri;
  footL: Tri;
  footR: Tri;
  tailSwing: number;
  headTilt: number;
  squash: number;
};

/** 静止站姿的四肢位置，所有动作都以它为基准混合 */
export const STAND_POSE: Omit<Pose, "root"> = {
  rotZ: 0,
  rotY: 0,
  handL: [-0.36, -0.02, 0.06],
  handR: [0.36, -0.02, 0.06],
  footL: [-0.16, -0.62, 0.02],
  footR: [0.16, -0.62, 0.02],
  tailSwing: 0,
  headTilt: 0,
  squash: 1,
};

/**
 * 双手中点（相对髋部的局部坐标）。**手里那件东西的挂点**。
 *
 * 递给 / 合抬的道具位置必须是"手算出来的"，不能是"屏幕上挑一个点"。
 * 前者在换角色体型、换动作、换景别时都自动跟着手；后者只能对上某一帧，
 * 于是全片里道具一会儿贴着手、一会儿离手半尺。
 */
export function gripLocal(pose: Pose): Tri {
  /**
   * 挂点是**前伸的那只手**（局部 +x），不是两手的中点。
   *
   * 中点只对"双手捧在胸前"成立；双人动作的手是一伸一垂，中点会落回肚皮，
   * 东西就贴在身上而不是递在两人之间。朝向由 facing 镜像，所以这只手
   * 永远朝着对方——两个人各自伸出的手之间的空隙，正是道具该在的位置。
   */
  return [pose.handR[0], pose.handR[1], pose.handR[2]];
}

/**
 * 局部点 → 世界点：施加躯干倾角，再按朝向镜像。
 *
 * 与 Puppet2D 的投影是同一套约定（先绕髋旋转、再翻左右），所以这里算出的
 * "手在世界里的位置"和画面上画出来的手是同一个位置。分成两处算就会出现
 * "道具在手的右边一指远"——因为有一步忘了镜像。
 */
export function localToWorld(root: Tri, pose: Pose, local: Tri, facing: 1 | -1): Tri {
  const c = Math.cos(pose.rotZ);
  const s = Math.sin(pose.rotZ);
  return [
    root[0] + (local[0] * c - local[1] * s) * facing,
    root[1] + local[0] * s + local[1] * c,
    root[2] + local[2],
  ];
}

/** 脚底离地容差：低于它算"踩在地上" */
export const FEET_GROUND_EPS = 0.12;

/**
 * 段落续接的高度位移（carry.y）。
 *
 * 位置连续是刚需：walk 从画面外走到正中、climb 爬到滑梯顶，下一段要从
 * 上一段停下的地方开始。但 root.y 有两种语义——**路径终点**（climb 收尾的
 * 1.5）和**姿态高度**（sit 的 0.28）。把后者按前者继承，就是"腿坐着、
 * 人悬空"（任务 96 scene-2）。判据只看上一段收尾时脚是否离地：离地（爬到
 * 高处）才继承，踩在地上就让本段用自己的 root 坐下/站起。
 */
export function sequenceCarryY(
  cursorY: number | null,
  startRootY: number,
  prevFeetLow: number,
  groundEps = FEET_GROUND_EPS,
): number {
  return cursorY !== null && prevFeetLow > groundEps ? cursorY - startRootY : 0;
}

/**
 * 两个姿态之间的线性混合（t=0 取 a，t=1 取 b）。
 *
 * 用途是一幕多动作的**段落接缝**：走路末帧手臂在体侧，point 首帧手臂已平举，
 * 硬切会"啪"地跳一下。混合的是关节目标点，不是渲染结果——所以 2D 的两段肢体
 * 求解、3D 的圆柱朝向都会自动跟上，不需要各自再写一份过渡。
 *
 * 不做弧线插值、不处理重心偏移：姿态差本来就是给人看的过渡，8 帧内线性足够；
 * 弧线会让"抬手"变成"绕身体划一圈"，反而更假。
 */
export function blendPose(a: Pose, b: Pose, t: number): Pose {
  const k = clamp(t, 0, 1);
  const mix = (x: number, y: number) => x + (y - x) * k;
  const mixPoint = (x: Tri, y: Tri): Tri => [mix(x[0], y[0]), mix(x[1], y[1]), mix(x[2], y[2])];
  return {
    root: mixPoint(a.root, b.root),
    rotZ: mix(a.rotZ, b.rotZ),
    rotY: mix(a.rotY, b.rotY),
    handL: mixPoint(a.handL, b.handL),
    handR: mixPoint(a.handR, b.handR),
    footL: mixPoint(a.footL, b.footL),
    footR: mixPoint(a.footR, b.footR),
    tailSwing: mix(a.tailSwing, b.tailSwing),
    headTilt: mix(a.headTilt, b.headTilt),
    squash: mix(a.squash, b.squash),
  };
}

/* ------------------------------------------------------------------ *
 * 数据式动作：关键帧表 → 姿态
 *
 * 这里只做两件事：插值、校验。**不认识任何具体动作**——加动作在
 * motion-clips.ts 里加数据。
 * ------------------------------------------------------------------ */

const EASE_FNS: Record<string, (t: number) => number> = {
  linear: (t) => t,
  in: (t) => t * t,
  out: (t) => 1 - (1 - t) * (1 - t),
  // 起停都有加速段：这是三维动画里"抬手"的默认手感
  inOut: (t) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t)),
};

/** 关键帧增量 → 完整姿态。没写的通道取站姿，所以数据只要写"变化的部分" */
export function poseOfDelta(delta: PoseDelta): Pose {
  return {
    root: [0, SPEC.standHipY + (delta.dy ?? 0), 0],
    rotZ: delta.rotZ ?? 0,
    rotY: delta.rotY ?? 0,
    handL: delta.handL ?? STAND_POSE.handL,
    handR: delta.handR ?? STAND_POSE.handR,
    footL: delta.footL ?? STAND_POSE.footL,
    footR: delta.footR ?? STAND_POSE.footR,
    tailSwing: delta.tailSwing ?? 0,
    headTilt: delta.headTilt ?? 0,
    squash: delta.squash ?? 1,
  };
}

/**
 * 关键帧插值。`t` 是**归一化时间** 0..1（= 帧 / (时长-1)）。
 *
 * 归一化是数据式的关键收益：同一份"挥手"在 1.5 秒幕和 6 秒幕里都成立，
 * 后端因此**不必知道动作时长**——它只给动词，不换算帧数。
 *
 * 插值直接复用 `blendPose`（关节目标点线性混合），不另写一套：
 * 同一个动作在两段之间的接缝、以及同一动作内部的关键帧，用的是同一套过渡规则，
 * 不会出现"接缝是弧线、帧间是直线"的两种手感。
 */
export function poseFromClip(clip: MotionClip, t: number): Pose {
  const keys = clip.keys;
  if (!keys.length) return poseOfDelta({});
  const u = clamp(t, 0, 1);

  let i = 0;
  while (i < keys.length - 2 && u > keys[i + 1].at) i += 1;
  const from: Keyframe = keys[i];
  const to: Keyframe = keys[i + 1] ?? keys[i];
  if (to.at <= from.at) return poseOfDelta(to.pose);

  const raw = clamp((u - from.at) / (to.at - from.at), 0, 1);
  // 端点直接返回，不走插值：k=1 时 a+(b-a)*1 会带出 1e-17 的浮点残差，
  // 抽帧时看不出来，但"动作末帧必须精确等于站姿"这条断言会红。
  if (raw <= 0) return poseOfDelta(from.pose);
  if (raw >= 1) return poseOfDelta(to.pose);
  const ease = EASE_FNS[from.ease ?? 'inOut'] ?? EASE_FNS.inOut;
  return blendPose(poseOfDelta(from.pose), poseOfDelta(to.pose), ease(raw));
}

/**
 * 动作表的校验。返回问题清单，空数组 = 通过。
 *
 * 为什么值得写：函数式原语的错只能靠抽帧看，数据式的错可以算出来。
 * 其中两条是"手感问题变成算术问题"：
 *   1. 手离肩超过臂长 → `clampReach` 会把手臂拉直截断，画面上是"手停在半空、
 *      前臂不跟着走"（`hold` 第一版就是这类，靠人眼才发现）；
 *   2. 脚落到地面以下 → 下蹲没抬脚，画面上是脚插进草里。
 */
export function normalizeClip(clip: MotionClip): string[] {
  const issues: string[] = [];
  const keys = clip.keys;
  if (!Array.isArray(keys) || keys.length < 2) {
    return [`${clip.id}: keys 少于 2 帧`];
  }
  if (Math.abs(keys[0].at - 0) > 1e-6) issues.push(`${clip.id}: 首帧 at 必须是 0`);
  if (Math.abs(keys[keys.length - 1].at - 1) > 1e-6) issues.push(`${clip.id}: 末帧 at 必须是 1`);

  const CHANNELS = new Set([
    'handL', 'handR', 'footL', 'footR',
    'rotZ', 'rotY', 'tailSwing', 'headTilt', 'squash', 'dy',
  ]);
  const ARM_TOLERANCE = 1e-6;
  let prevAt = -Infinity;

  for (const key of keys) {
    if (!(key.at > prevAt)) issues.push(`${clip.id}: at 必须严格递增（${prevAt} → ${key.at}）`);
    prevAt = key.at;

    for (const name of Object.keys(key.pose)) {
      if (!CHANNELS.has(name)) issues.push(`${clip.id}: 未知通道 ${name}`);
    }
    // 没写的通道取站姿：校验必须对**有效姿态**做。否则「只写了 dy 的蹲下」
    // 会漏过脚穿地检查——脚没写就等于沿用站姿的 -0.62，照样插进地面。
    const handL = key.pose.handL ?? STAND_POSE.handL;
    const handR = key.pose.handR ?? STAND_POSE.handR;
    const footL = key.pose.footL ?? STAND_POSE.footL;
    const footR = key.pose.footR ?? STAND_POSE.footR;
    const { dy, squash } = key.pose;

    // 手不能超出臂长：肩关节在 ±SPEC.shoulder[0], SPEC.shoulder[1]
    const reach = (hand: Tri, side: 1 | -1) => {
      const dx = hand[0] - side * SPEC.shoulder[0];
      const dyy = hand[1] - SPEC.shoulder[1];
      const dz = hand[2] - SPEC.shoulder[2];
      return Math.sqrt(dx * dx + dyy * dyy + dz * dz);
    };
    if (handL && reach(handL, -1) > SPEC.armLen + ARM_TOLERANCE) {
      issues.push(`${clip.id}@${key.at}: 左手离肩 ${reach(handL, -1).toFixed(3)} > 臂长 ${SPEC.armLen}`);
    }
    if (handR && reach(handR, 1) > SPEC.armLen + ARM_TOLERANCE) {
      issues.push(`${clip.id}@${key.at}: 右手离肩 ${reach(handR, 1).toFixed(3)} > 臂长 ${SPEC.armLen}`);
    }

    // 脚不能穿地：世界 y = standHipY + dy + foot.y，地面是 0
    const ground = SPEC.standHipY + (dy ?? 0);
    for (const [label, foot] of [['左脚', footL], ['右脚', footR]] as const) {
      if (foot && ground + foot[1] < -1e-6) {
        issues.push(`${clip.id}@${key.at}: ${label}穿地（${(ground + foot[1]).toFixed(3)}）`);
      }
    }

    if (squash !== undefined && (squash < 0.8 || squash > 1.2)) {
      issues.push(`${clip.id}@${key.at}: squash ${squash} 超出 [0.8, 1.2]`);
    }
    if (dy !== undefined && (dy < -0.5 || dy > 0.5)) {
      issues.push(`${clip.id}@${key.at}: dy ${dy} 超出 [-0.5, 0.5]`);
    }
  }
  return issues;
}

/** 这个动作需要哪些运动学参数（函数式查旧表，数据式读 clip 自己声明的） */
export function motionRequires(motion: string): Array<keyof MotionInput> {
  const clip = MOTION_CLIPS[motion];
  if (clip) return (clip.requires ?? []) as Array<keyof MotionInput>;
  return FUNCTION_MOTION_REQUIRES[motion] ?? [];
}

/**
 * 函数式动作。这里只留"关键帧表达不了"的：需要周期（呼吸、步频）或
 * 需要读世界几何（梯子横档、滑面、球）的动作。
 * 普通原地动作请加到 motion-clips.ts，不要往这里加。
 */
export const FUNCTION_MOTIONS = [
  'idle',
  'speak',
  'point',
  'walk',
  'enter',
  'climb',
  'slide',
  'dribble',
  'cheer',
  'sit',
  /**
   * 双手在身前托着一件东西（递给 / 单人手持）。
   *
   * 这不是"站着手抬一点"的同义反复：这两个动作的语义是"东西在谁手里"，
   * 所以手必须有一个**确定的目标点**，道具才能挂上去。手势一旦是浮动的，
   * 道具就得另算一条时间线，两条线迟早会错开（"东西悬在离手一掌远的地方"）。
   */
  'hold',
  /**
   * 合抬：两人各托一侧，把东西从低处举起来。
   *
   * 与 hold 分开是因为 hold 是**状态**（东西停在对方身前），合抬是**事件**
   * （东西从低处被举高）。静态帧里两者曾经完全同构，VLM 与孩子读到的都是
   * "两个人站着扶东西"（任务 90 的 blocker）。
   */
  'lift',
] as const;
export type FunctionMotion = (typeof FUNCTION_MOTIONS)[number];

/**
 * 动作词汇表 = 函数式 + 数据式。
 *
 * `MotionOp` 从字面量联合改成 `string`，和 `Venue` 同处理：动作是**开放内容**，
 * 让类型系统当白名单，加一个动作就得改类型定义——那正是"局限到特定动作"的载体。
 * 丢掉的编译期穷举由 `motion-clip.spec.ts` 遍历真实数据补偿（覆盖面更全：
 * 后加的数据式动作也会被扫到）。
 */
export type MotionOp = string;
export const MOTION_OPS: readonly string[] = [...FUNCTION_MOTIONS, ...Object.keys(MOTION_CLIPS)];

/** 动作输入：只含运动学需要的字段，渲染相关的（配色/名条/素材）不在这里 */
export type MotionInput = {
  motion: MotionOp;
  durationFrames: number;
  /** 世界坐标轨迹端点，y 向上 */
  start?: Tri;
  end?: Tri;
  bounce?: { periodFrames: number; height: number };
  ballRestY?: number;
  /** climb：阶梯数量 */
  steps?: number;
};

const mixTri = (a: Tri, b: Tri, t: number): Tri => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];

/** 把一段位移曲线（0..1）映射到起终点之间 */
const alongPath = (start: Tri, end: Tri, t: number): Tri => mixTri(start, end, t);

/* ------------------------------------------------------------------ *
 * 状态类：站着、说话、欢呼、坐下
 * ------------------------------------------------------------------ */

function idlePose(frame: number, amp = 1): Pose {
  // 呼吸：4 秒一个来回，起伏 1.2cm，肉眼刚好能看出"活着"
  const breath = Math.sin(frame / 14) * 0.012 * amp;
  return {
    root: [0, SPEC.standHipY + breath, 0],
    rotZ: 0,
    rotY: 0,
    handL: [STAND_POSE.handL[0], STAND_POSE.handL[1] + breath * 0.5, STAND_POSE.handL[2]],
    handR: [STAND_POSE.handR[0], STAND_POSE.handR[1] + breath * 0.5, STAND_POSE.handR[2]],
    footL: STAND_POSE.footL,
    footR: STAND_POSE.footR,
    tailSwing: Math.sin(frame / 11) * 0.25,
    headTilt: Math.sin(frame / 20) * 0.03,
    squash: 1,
  };
}

function speakPose(frame: number): Pose {
  const base = idlePose(frame, 0.8);
  // 说话的手势：右手抬起做强调，跟着语气分句起伏（不是匀速摆）
  const beat = Math.sin(frame / 6);
  const lift = Math.max(0, Math.sin(frame / 9));
  return {
    ...base,
    handR: [0.4, -0.02 + lift * 0.26, 0.14 + beat * 0.03],
    // 点头幅度比 idle 大：说话时头部是最先被注意到的地方
    headTilt: Math.sin(frame / 8) * 0.06,
  };
}

/**
 * 指认：右臂向侧前方平伸，指尖略高于肩，手腕有细小抖动。
 *
 * 单独一个原语而不是复用 speak 的抬手，因为两者在孩子眼里是两件事：
 * speak 是"我在说"，手在身前比划；point 是"看那个"，手臂明确指向画面另一侧
 * 的道具。合成一个动作会让"指着滑梯"看起来像"在滑梯旁边自言自语"。
 */
function pointPose(frame: number): Pose {
  const base = idlePose(frame, 0.7);
  // 持续平举会像假人，加一个幅度很小、周期较慢的呼吸式浮动
  const drift = Math.sin(frame / 16) * 0.025;
  const wobble = Math.sin(frame / 9) * 0.012;
  return {
    ...base,
    // 手臂要接近水平（肩在 y=0.42），并且 x 伸到躯干轮廓之外（半径 0.3），
    // 否则手掌会被躯干吃掉，画面上只剩躯干侧面鼓出一个疙瘩。
    handR: [0.78, 0.34 + drift, 0.2 + wobble],
    // 左臂自然下垂略后摆：x 不能收到 -0.26 以内，那会让上臂折进身体
    handL: [-0.34, -0.06, 0.04],
    // 上半身朝指向侧轻微侧倾：孩子读"指着那边"主要看身体朝向，不看手指
    rotZ: -0.04 + drift * 0.4,
    headTilt: -0.04,
  };
}

function cheerPose(frame: number): Pose {
  const base = idlePose(frame, 0.6);
  // 双手举高 + 弹跳，庆祝类分镜用
  const hop = Math.abs(Math.sin(frame / 7));
  return {
    ...base,
    root: [0, SPEC.standHipY + hop * 0.12, 0],
    handL: [-0.42, 0.5 + hop * 0.08, 0.1],
    handR: [0.42, 0.5 + hop * 0.08, 0.1],
    footL: [-0.18, -0.62 + hop * 0.1, 0.02],
    footR: [0.18, -0.62 + hop * 0.1, 0.02],
    headTilt: -0.1,
    tailSwing: Math.sin(frame / 6) * 0.5,
  };
}

function sitPose(frame: number): Pose {
  const swing = Math.sin(frame / 9) * 0.05;
  /**
   * 坐在地上：髋部要**低到接近地面**，脚掌落在身前的地面上。
   * 旧的髋部只比站姿低 0.26、脚还悬在 0.1 高度，投影后读起来就是
   * "一个人半蹲/往后仰"，旁白说"坐下来"时画面仍是站姿。
   * 髋高 0.28 ≈ 躯干半径：躯干下沿贴地，脚向前伸到 x=0.4 且 y=0。
   */
  return {
    root: [0, SPEC.standHipY - 0.38, 0],
    rotZ: 0,
    rotY: 0,
    handL: [-0.3, -0.02 + swing * 0.4, 0.18],
    handR: [0.32, -0.02 - swing * 0.4, 0.18],
    // 坐着时腿向前伸，脚落在身体前方的地面上（世界 y≈0）
    footL: [0.38, -0.28, -0.12],
    footR: [0.38, -0.28, 0.12],
    tailSwing: Math.sin(frame / 10) * 0.3,
    headTilt: 0,
    squash: 1,
  };
}

/**
 * 托举：**朝向对方的那只手臂前伸**，另一只自然垂在体侧。
 *
 * 为什么不是"双手在胸前捧着"（第一版就是这么写的）：
 * 正面视角里，双手收到身前画出来是"抱胸/比划"，因为手臂在投影上只能往
 * 身体中线折——两道弯都朝内，看着像在跟自己的肚子较劲。而双人动作要表达的是
 * "把东西递到对方面前"，能读出来的只有**伸出去的那条手臂**。
 *
 * 两个约束决定了手的位置：
 *   - 肩到手 0.46，接近臂长 0.54：再近手臂就折成"抱胸"，再远会被 clampReach 钳制，
 *     画面上是手停在半空、前臂不跟着走；
 *   - 手在身体轮廓之外（局部 x 0.72 > 躯干半径 0.3）：东西才不在肚皮上，
 *     而是在两人之间的空当里。
 */
function holdPose(frame: number): Pose {
  const base = idlePose(frame, 0.6);
  const breathe = Math.sin(frame / 15) * 0.012;
  return {
    ...base,
    // 局部 +x 是"角色前方"（由 facing 镜像）：两个人各自把这条手臂伸向对方
    handR: [0.72, 0.29 + breathe, 0.26],
    // 另一侧自然下垂略前摆：抬到胸口就变成"双手捧"，那是另一种语义
    handL: [-0.34, -0.04 + breathe, 0.1],
    rotZ: 0.05,
    headTilt: 0.05,
  };
}

/**
 * 合抬：两人各托一侧，俯身托住 → 起身举到肩上方。
 *
 * 竖向轨迹是这一段存在的理由：hold 的姿态在整幕里不变，静态帧只能读到
 * "扶着东西"；"一起抬"的语义在时间上（东西从低处被举高），所以必须让
 * 挂点真的上升。手的目标点仍是两人之间的前伸手（`gripLocal`），道具跟着
 * 手走，不另算一条时间线。
 *
 * 节奏按帧数定长而不是按整幕比例：长幕（旁白 12 秒）里按比例会把"抬"
 * 拖成六秒，孩子看到的是慢动作。俯身段与抬举段都封顶，之后保持高举。
 */
function liftPose(input: MotionInput, frame: number): Pose {
  const dur = Math.max(2, input.durationFrames || 90);
  const pickup = clamp(Math.round(dur * 0.12), 8, 30);
  const riseFrames = clamp(Math.round(dur * 0.3), 30, 72);
  const rise = smooth(clamp((frame - pickup) / riseFrames, 0, 1));
  const dip = 1 - rise;
  const breathe = Math.sin(frame / 15) * 0.008;
  /**
   * 俯身 0.14：再低手臂就够不到地面上的东西（肩到手的臂长 0.54），
   * 脚掌上收同样的量保持脚底贴地，膝盖弯曲由两段肢体求解画出。
   */
  const dipDrop = 0.14;
  const hipY = SPEC.standHipY - dipDrop * dip;
  return {
    root: [0, hipY + breathe * 0.3, 0],
    rotZ: 0.08 * dip - 0.03 * rise,
    rotY: 0,
    // 前伸手：腰前（低位）→ 肩上方（高位）。x 不变，道具始终停在两人之间。
    handR: [0.6, lerp(0.0, 0.82, rise) + breathe, 0.12],
    // 另一只手臂自然下垂略前摆：与 hold 同一轮廓，合抬的力量来自前伸手与身体
    handL: [-0.32, -0.02 + breathe, 0.1],
    footL: [-0.16, -0.62 + dipDrop * dip, 0.02],
    footR: [0.16, -0.62 + dipDrop * dip, 0.02],
    tailSwing: Math.sin(frame / 11) * 0.18,
    headTilt: 0.1 * dip - 0.06 * rise,
    squash: 1,
  };
}

/* ------------------------------------------------------------------ *
 * 位移类：走、入场、爬
 * ------------------------------------------------------------------ */

/**
 * 走路：双腿反相摆动，双臂与对侧腿同相。
 * 关键不是"位移多少"，而是"支撑脚在地面不动、摆动脚离地"——
 * 前者决定看起来像不像滑行，后者决定有没有"一步一步"的节奏。
 */
function walkPose(input: MotionInput, frame: number, cycles = 2.4): Pose {
  const dur = Math.max(12, input.durationFrames || 90);
  const u = clamp(frame / dur, 0, 1);
  const start = input.start ?? [0, SPEC.standHipY, 0];
  const end = input.end ?? [0, SPEC.standHipY, 0];
  // 起止各留 12% 做加减速：匀速走像传送带
  const travel = smooth(clamp((u - 0.06) / 0.86, 0, 1));
  const root = alongPath(start, end, travel);

  const legPhase = 2 * Math.PI * cycles * u;
  const swingL = Math.sin(legPhase);
  const swingR = Math.sin(legPhase + Math.PI);
  // 抬脚只取正半周：脚在地面时不上下飘
  const liftL = Math.max(0, swingL) * 0.15;
  const liftR = Math.max(0, swingR) * 0.15;
  // 身体上下：一个步幅两次起伏（双脚各一次支撑）
  const bob = Math.abs(Math.sin(legPhase)) * 0.022;

  return {
    root: [root[0], root[1] + bob, root[2]],
    rotZ: 0.04,
    rotY: 0,
    handL: [-0.36 + swingR * 0.12, -0.02 + Math.abs(swingR) * 0.03, 0.06],
    handR: [0.36 + swingL * 0.12, -0.02 + Math.abs(swingL) * 0.03, 0.06],
    // 2D 是正面视角，"前后"没有第三个维度可表现：脚如果左右摆到 ±0.2，
    // 会和 ±0.16 的基础站距抵消、两腿交叉成一坨。所以横向几乎不动，
    // 走路全靠"抬脚交替"与身体起伏来读——这是正面视角唯一诚实的手段。
    footL: [-0.17, -0.62 + liftL, 0.02],
    footR: [0.17, -0.62 + liftR, 0.02],
    tailSwing: Math.sin(legPhase * 0.5) * 0.35,
    headTilt: Math.sin(legPhase) * 0.04,
    squash: 1,
  };
}

/** 入场：和走路同一套腿部节奏，但带淡入感——前 8 帧重心略低，像刚迈进来 */
function enterPose(input: MotionInput, frame: number): Pose {
  const walk = walkPose(input, frame, 2.0);
  const settle = smooth(clamp(frame / 18, 0, 1));
  return {
    ...walk,
    root: [walk.root[0], walk.root[1] - (1 - settle) * 0.05, walk.root[2]],
    headTilt: walk.headTilt - (1 - settle) * 0.1,
  };
}

/**
 * 爬梯子：这是"爬上滑梯"需要的那个动作，也是 2D 之前完全缺失的表达。
 *
 * 三条规则让它读起来像"爬"而不是"向上飘"：
 *  1. 上升是离散的——重心按阶跳，每阶内部用 smooth 过渡，视觉上有停顿；
 *  2. 手脚交替——一侧脚抬起时，对侧手在向上够（同手同脚会像僵尸）；
 *  3. 身体前倾——贴着梯子，不是直立在旁边。
 */
function climbPose(input: MotionInput, frame: number): Pose {
  const dur = Math.max(24, input.durationFrames || 120);
  const u = clamp(frame / dur, 0, 1);
  const steps = Math.max(1, Math.round(input.steps ?? 4));
  // 末 12% 停在顶端站稳，不然最后一帧还在动
  const p = clamp(u / 0.88, 0, 1) * steps;
  const k = Math.min(steps - 1, Math.floor(p));
  const phase = clamp(p - k, 0, 1);
  const progress = clamp((k + smooth(phase)) / steps, 0, 1);

  const start = input.start ?? [-0.55, SPEC.standHipY, 0];
  const end = input.end ?? [-0.55, SPEC.standHipY + CLIMB.step * steps, 0];
  const root = alongPath(start, end, progress);
  const stepH = Math.max(0.05, (end[1] - start[1]) / steps);

  // 每阶换主导侧：同手同脚看起来像僵尸
  const lead = k % 2 === 0 ? 1 : -1;
  // 两只手脚各有相位，副侧落后半阶，形成"抓—拉—换"的交替
  const phaseLead = phase;
  const phaseTrail = (phase + 0.5) % 1;

  /**
   * 手为什么不是"相对髋部固定"：
   * 手抓住横档之后，横档在世界里不动，身体往上走 → 手相对髋部越来越低，
   * 手臂从伸直变成弯曲；跨到下一阶时手跳到上一根横档，重新伸直。
   * 如果让 hand 相对髋部恒定，画面上就是"手黏在梯子上跟身体一起滑"，
   * 完全没有"一把一把往上抓"的感觉。这是爬梯最关键的一条。
   */
  const gripY = (ph: number) => CLIMB.gripY - ph * stepH;
  // 另一只手在换手：从上一档松手，收到胸前再抓上去
  const reachY = (ph: number) => CLIMB.reachY - ph * stepH * 0.6;

  /**
   * 手的横向位置来自"攀爬握距"，梯子立杆间距再由它反推（setpiece.LADDER）。
   * 反过来先定梯子宽度、再把手摆上去，就会出现手落在立杆外侧——画面上是
   * 熊抱着梯子的两边，抓空。0.96 让掌心落在立杆内侧而不压线。
   */
  const handX = (ACTOR.gripWidth / 2) * 0.96;
  const handLead: Tri = [lead * handX, gripY(phaseLead), 0.18];
  const handTrail: Tri = [-lead * handX, reachY(phaseTrail), 0.12];

  // 脚：踩住的那只不抬，抬起的那只收到脚踝高度再踩下一档
  const stepLift = (ph: number) => Math.max(0, Math.sin(Math.PI * ph)) * 0.2;
  const footLeadY = -0.62 + stepLift(phaseLead) * (phaseLead < 0.5 ? 1 : 0.2);
  const footTrailY = -0.62 + stepLift(phaseTrail) * (phaseTrail < 0.5 ? 1 : 0.2);

  return {
    root: [root[0], root[1], root[2]],
    // 倾角只能很小：gripY 是按"局部 y 差"算的，而投影会施加 rotZ，
    // 倾 18° 会把手的实际高度抬高 0.065（约两根横档间距的一半），
    // 手脚于是落在横档之间——看起来就是"手悬在半空"。
    // 爬直梯本来也接近直立，前倾由手/脚的前后位置表达，不靠整体旋转。
    rotZ: 0.05 + Math.sin(p * Math.PI) * 0.02,
    rotY: 0,
    handL: lead > 0 ? handLead : handTrail,
    handR: lead > 0 ? handTrail : handLead,
    footL: [-0.17, lead > 0 ? footLeadY : footTrailY, 0.04],
    footR: [0.17, lead > 0 ? footTrailY : footLeadY, 0.04],
    tailSwing: Math.sin(p * Math.PI) * 0.3,
    headTilt: -0.14 + phase * 0.04,
    squash: 1,
  };
}

/* ------------------------------------------------------------------ *
 * 滑滑梯（原有 3D 动作，逻辑一字未改，只把入参类型收窄到运动学字段）
 * ------------------------------------------------------------------ */

/**
 * 滑到底后站起来的位置：从滑道末端再沿行进方向走这么远。
 *
 * 这是**落地点**的唯一来源。排队同伴的站位必须从同一个落地点往外排：
 * 以前站位从滑道末端直接 +1.0、站姿却已经 +0.8，两者只差 0.2 个身位，
 * 同伴就贴在滑下来的人身上（任务 90 scene-4 判 major）。几何量只能有一个
 * 出处，见 world.slideWaitingStations。
 */
export const SLIDE_STAND_AHEAD = 0.8;

export function slidePose(input: MotionInput, frame: number): Pose {
  const dur = Math.max(24, input.durationFrames || 90);
  const u = clamp(frame / dur, 0, 1);
  // 加速度曲线：起滑慢、中段快、到底前不再加速（u^1.5 而不是线性）
  const travel = Math.pow(u, 1.5);

  const start = input.start ?? [-3.1, 2.7, 0];
  const end = input.end ?? [2.9, 0.3, 0];
  const sx = start[0];
  const sy = start[1];
  const ex = end[0];
  const ey = end[1];
  const dx = ex - sx;
  const dy = ey - sy;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const angle = Math.atan2(dy, dx);

  // 沿滑面 4% → 96%：起点落在平台上，终点停在滑面底端
  const p = lerp(0.04, 0.96, travel);
  const px = sx + dx * p;
  const py = sy + dy * p;

  // 坐姿：髋部沿法线抬起 SLIDE_SEAT_LIFT（躯干底 -0.28 刚好压在滑面上），双腿沿滑面
  // 向前伸出而不是垂到板下面——垂下去会被滑板挡住，看起来像"浮在板上"。
  const slideRoot: Tri = [px + nx * SLIDE_SEAT_LIFT, py + ny * SLIDE_SEAT_LIFT, 0];
  const swing = Math.sin(frame / 5) * 0.06;
  const sitting: Omit<Pose, "root"> = {
    rotZ: angle + 0.1,
    rotY: 0,
    handL: [-0.4, 0.74 + swing, 0.2],
    handR: [0.4, 0.74 - swing, 0.2],
    footL: [0.5, 0.12 + swing * 0.5, -0.14],
    footR: [0.5, 0.12 - swing * 0.5, 0.14],
    tailSwing: Math.sin(frame / 8) * 0.5,
    headTilt: -0.12,
    squash: 1,
  };

  // 最后一程站起来：坐姿 → 站姿，位置从滑面底端落到地面
  const standT = smooth(clamp((u - 0.9) / 0.1, 0, 1));
  // 落地点要离开滑道末端：贴着末端站会和斜板叠在一起，像被插穿。
  // 偏移沿行进方向（滑道也可以从右往左），排队站位读同一个常量。
  const standRoot: Tri = [ex + (dx >= 0 ? 1 : -1) * SLIDE_STAND_AHEAD, SPEC.standHipY, 0];
  const root: Tri = [
    lerp(slideRoot[0], standRoot[0], standT),
    lerp(slideRoot[1], standRoot[1], standT),
    lerp(slideRoot[2], standRoot[2], standT),
  ];

  return {
    root,
    rotZ: lerp(sitting.rotZ, STAND_POSE.rotZ, standT),
    rotY: 0,
    handL: mixTri(sitting.handL, STAND_POSE.handL, standT),
    handR: mixTri(sitting.handR, STAND_POSE.handR, standT),
    footL: mixTri(sitting.footL, STAND_POSE.footL, standT),
    footR: mixTri(sitting.footR, STAND_POSE.footR, standT),
    tailSwing: lerp(sitting.tailSwing, 0, standT),
    headTilt: lerp(sitting.headTilt, 0, standT),
    squash: 1,
  };
}

/* ------------------------------------------------------------------ *
 * 拍球
 *
 * 接触关系是这一段的核心：球的 Y 由周期函数给出，接触帧固定在周期边界；
 * 熊掌只在球接近最高点时压住球顶，其余相位手停在更高的位置，球离手落地
 * 再弹回。因此静止帧里始终读得出"球在手与地面之间"，而不是"球被抱在
 * 胸前"——单帧画面是 VLM 与孩子唯一能看到的东西。
 * ------------------------------------------------------------------ */

export function dribblePose(
  input: MotionInput,
  frame: number,
): { pose: Pose; ball: Tri; squash: number; spin: number } {
  const period = Math.max(6, input.bounce?.periodFrames ?? 18);
  const height = Math.max(0.2, input.bounce?.height ?? 0.62);
  const rest = input.ballRestY ?? 0.27;
  const radius = BALL_RADIUS;

  const cyclePhase = (((frame % period) + period) % period) / period;
  const lift = Math.abs(Math.sin(Math.PI * cyclePhase));
  const ballY = rest + height * lift;

  // 球在小熊右侧、同一景深平面内：再往前放会让手臂藏在球后面，
  // 孩子看到的是"一颗球悬在耳边"，不是"熊掌在拍球"。
  const ballX = 0.72;
  const ballZ = 0.15;
  const ball: Tri = [ballX, ballY, ballZ];

  // 落地附近压扁，最高点恢复
  const contact = clamp(1 - (ballY - rest) / 0.14, 0, 1);
  const squash = 1 - 0.12 * contact;
  const spin = frame * 0.1;

  // 身体随球起伏：球到手边时微微下蹲，球飞起时站直
  const hipY = SPEC.standHipY - 0.07 * (1 - lift);
  const root: Tri = [0, hipY, 0];

  /**
   * 掌高 = 球顶 + 间隙，间隙随球下落张开（接触 0.02 → 落地 0.28 世界单位）。
   * 之前手掌钉在球顶（球心 + 0.9R）是"永远接触"：物理上说得通，但任何一帧
   * 都像把球捧在手里。现在只有最高点附近真正接触，球先离开手再落地弹回——
   * "拍"这件事只在时间上成立，静止帧必须靠间隙表达它。
   */
  const ballTop = ballY + radius;
  const handHover = 0.02 + 0.26 * (1 - lift);
  const handR: Tri = [ballX, ballTop + handHover - hipY, ballZ + 0.11];
  // 左臂自然摆动配平
  const handL: Tri = [-0.38, -0.02 + Math.sin(frame / 7) * 0.05, 0.08];
  // 脚随下蹲略微屈膝
  const kneeDrop = 0.07 * (1 - lift);
  const footL: Tri = [-0.16, -0.62 + kneeDrop, 0.02];
  const footR: Tri = [0.16, -0.62 + kneeDrop, 0.02];

  return {
    pose: {
      root,
      rotZ: 0,
      // 身体正对镜头：转身体会把手臂目标点一起转走，掌心就贴不到球了
      rotY: 0,
      handL,
      handR,
      footL,
      footR,
      tailSwing: Math.sin(frame / 9) * 0.35,
      headTilt: 0.18 + lift * 0.05,
      squash: 1,
    },
    ball,
    squash,
    spin,
  };
}

/* ------------------------------------------------------------------ *
 * 分发：新增原语只在这里加一行，渲染器不动
 * ------------------------------------------------------------------ */

export function poseAt(input: MotionInput, frame: number): Pose {
  // 数据式动作先查表。查不到才进 switch——所以这一段不影响任何函数式的行为
  // （验收要求：11 个旧原语逐帧数值完全不变）。
  const clip = MOTION_CLIPS[input.motion];
  if (clip) {
    const dur = Math.max(2, input.durationFrames || 90);
    return poseFromClip(clip, clamp(frame / (dur - 1), 0, 1));
  }

  switch (input.motion) {
    case 'slide':
      return slidePose(input, frame);
    case 'dribble':
      return dribblePose(input, frame).pose;
    case 'walk':
      return walkPose(input, frame);
    case 'enter':
      return enterPose(input, frame);
    case 'climb':
      return climbPose(input, frame);
    case 'speak':
      return speakPose(frame);
    case 'point':
      return pointPose(frame);
    case 'cheer':
      return cheerPose(frame);
    case 'sit':
      return sitPose(frame);
    case 'hold':
      return holdPose(frame);
    case 'lift':
      return liftPose(input, frame);
    case 'idle':
    default:
      return idlePose(frame);
  }
}

/** 函数式原语的参数需求。数据式动作把它写在 clip 的 `requires` 里 */
export const FUNCTION_MOTION_REQUIRES: Record<string, Array<keyof MotionInput>> = {
  idle: [],
  speak: [],
  point: [],
  cheer: [],
  sit: [],
  hold: [],
  lift: [],
  walk: ['start', 'end'],
  enter: ['start', 'end'],
  climb: ['start', 'end'],
  slide: ['start', 'end'],
  dribble: ['bounce'],
};
