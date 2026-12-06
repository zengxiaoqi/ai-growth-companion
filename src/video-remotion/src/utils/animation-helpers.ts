import { interpolate } from "remotion";

/**
 * Calculate staggered entrance frame for the N-th item.
 */
export function staggerDelay(
  index: number,
  baseDelay: number,
  perItemDelay: number,
): number {
  return baseDelay + index * perItemDelay;
}

/**
 * Cubic ease-in-out curve (0→1).
 */
export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Clamp a frame value to a safe range.
 */
export function clampFrame(frame: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, frame));
}

/**
 * Gentle pulsing scale for holding attention.
 * Returns a scale multiplier oscillating around `base`.
 */
export function pulseScale(
  frame: number,
  fps: number,
  frequency = 2,
  amplitude = 0.06,
  base = 1,
): number {
  const t = frame / fps;
  return base + Math.sin(t * frequency * Math.PI * 2) * amplitude;
}

/**
 * Returns how many characters should be visible for a typewriter effect.
 */
export function typewriterProgress(
  frame: number,
  totalChars: number,
  startFrame: number,
  framesPerChar: number,
): number {
  if (frame < startFrame) return 0;
  const elapsed = frame - startFrame;
  return Math.min(totalChars, Math.floor(elapsed / framesPerChar));
}

/**
 * Calculate grid position for items.
 * Single row for count <= 5, two rows for count > 5.
 */
export function getGridPosition(
  index: number,
  total: number,
  centerX: number,
  startY: number,
): { x: number; y: number; size: number } {
  const itemSize = total <= 5 ? 90 : 72;
  const gap = total <= 5 ? 20 : 16;

  if (total <= 5) {
    const totalWidth = total * itemSize + (total - 1) * gap;
    const startX = centerX - totalWidth / 2 + itemSize / 2;
    return { x: startX + index * (itemSize + gap), y: startY, size: itemSize };
  }

  const firstRow = Math.ceil(total / 2);
  const secondRow = total - firstRow;
  const row = index < firstRow ? 0 : 1;
  const col = row === 0 ? index : index - firstRow;
  const rowCount = row === 0 ? firstRow : secondRow;

  const rowWidth = rowCount * itemSize + (rowCount - 1) * gap;
  const startX = centerX - rowWidth / 2 + itemSize / 2;
  const rowY = startY + row * (itemSize + gap + 8);

  return { x: startX + col * (itemSize + gap), y: rowY, size: itemSize };
}

/**
 * Convert a progress value (0-1) to a parabolic arc Y offset.
 * Useful for hopping/bouncing animations.
 */
export function hopArc(progress: number, maxHeight: number): number {
  return -4 * maxHeight * progress * (progress - 1);
}

export type DiscreteHopState = {
  completedHops: number;
  activeHopIndex: number;
  progress: number;
  isLanded: boolean;
  arrivalFrame: number;
};

export function getDiscreteHopState(
  frame: number,
  startFrame: number,
  fps: number,
  hopCount: number,
): DiscreteHopState {
  const dwellFrames = Math.max(6, Math.round(fps * 0.28));
  const flightFrames = Math.max(10, Math.round(fps * 0.48));
  const segmentFrames = dwellFrames + flightFrames;
  const safeHopCount = Math.max(0, Math.trunc(hopCount));
  const arrivalFrame = startFrame + safeHopCount * segmentFrames;

  if (frame < startFrame || safeHopCount === 0) {
    return {
      completedHops: 0,
      activeHopIndex: 0,
      progress: 0,
      isLanded: frame >= startFrame,
      arrivalFrame,
    };
  }

  const elapsed = frame - startFrame;
  const completedHops = Math.min(safeHopCount, Math.floor(elapsed / segmentFrames));
  const activeHopIndex = Math.min(completedHops, Math.max(0, safeHopCount - 1));
  const segmentElapsed = elapsed - completedHops * segmentFrames;
  const progress = completedHops >= safeHopCount
    ? 1
    : Math.max(0, Math.min(1, (segmentElapsed - dwellFrames) / flightFrames));

  return {
    completedHops,
    activeHopIndex,
    progress,
    isLanded: completedHops >= safeHopCount || segmentElapsed <= dwellFrames || progress >= 1,
    arrivalFrame,
  };
}

export function getDeliveryCount(
  frame: number,
  startFrame: number,
  framesPerGift: number,
  total: number,
): number {
  if (frame < startFrame || total <= 0) return 0;
  return Math.min(total, Math.floor((frame - startFrame) / framesPerGift) + 1);
}

/**
 * Remotion-interpolate wrapper that maps frame range to 0-1 progress.
 */
export function frameToProgress(
  frame: number,
  startFrame: number,
  endFrame: number,
): number {
  return interpolate(frame, [startFrame, endFrame], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
}

/**
 * Map an emoji name to an actual emoji character.
 */
const EMOJI_MAP: Record<string, string> = {
  apple: "🍎",
  star: "⭐",
  ball: "⚽",
  heart: "❤️",
  flower: "🌸",
  cat: "🐱",
  dog: "🐶",
  bird: "🐦",
  fish: "🐟",
  sun: "☀️",
  moon: "🌙",
  rain: "🌧️",
  cloud: "☁️",
  tree: "🌳",
  seed: "🌰",
  sprout: "🌱",
  leaf: "🍃",
  snow: "❄️",
  happy: "😊",
  sad: "😢",
  angry: "😠",
  surprised: "😲",
  boy: "👦",
  girl: "👧",
  teacher: "👩‍🏫",
};

export function resolveEmoji(name: string, fallback = "⭐"): string {
  const normalized = name.trim().toLowerCase();
  if (EMOJI_MAP[normalized]) return EMOJI_MAP[normalized];
  // If it's already an emoji (contains non-ASCII), return as-is
  if (/[^\x00-\x7F]/.test(name)) return name;
  return fallback;
}

// ---------------------------------------------------------------------------
// SVG Item Descriptors — used by StorySceneScene for SVG-based rendering
// ---------------------------------------------------------------------------

export type SvgItemShape =
  | "tree"
  | "house"
  | "flower"
  | "book"
  | "basket"
  | "apple"
  | "sun"
  | "moon"
  | "cloud"
  | "rainbow"
  | "star"
  | "bird"
  | "fish"
  | "cat"
  | "dog"
  | "monkey"
  | "rabbit"
  | "bear"
  | "panda"
  | "penguin"
  | "elephant"
  | "lion"
  | "giraffe"
  | "frog"
  | "butterfly"
  | "bee"
  | "snake"
  | "turtle"
  | "owl"
  | "horse"
  | "cow"
  | "pig"
  | "chicken"
  | "banana"
  | "mountain"
  | "river"
  | "circle"
  | "rect"
  | "generic";

export type SvgItemDescriptor = {
  shape: SvgItemShape;
  primaryColor: string;
  secondaryColor: string;
  label: string;
};

const SVG_ITEM_MAP: Record<string, SvgItemDescriptor> = {
  tree: {
    shape: "tree",
    primaryColor: "#388E3C",
    secondaryColor: "#5D4037",
    label: "树",
  },
  flower: {
    shape: "flower",
    primaryColor: "#E91E63",
    secondaryColor: "#4CAF50",
    label: "花",
  },
  house: {
    shape: "house",
    primaryColor: "#FF8A65",
    secondaryColor: "#5D4037",
    label: "房子",
  },
  book: {
    shape: "book",
    primaryColor: "#42A5F5",
    secondaryColor: "#1A237E",
    label: "书",
  },
  basket: {
    shape: "basket",
    primaryColor: "#D7A86E",
    secondaryColor: "#8D6E63",
    label: "篮子",
  },
  apple: {
    shape: "apple",
    primaryColor: "#E53935",
    secondaryColor: "#C62828",
    label: "苹果",
  },
  sun: {
    shape: "sun",
    primaryColor: "#FFD54F",
    secondaryColor: "#FF8F00",
    label: "太阳",
  },
  moon: {
    shape: "moon",
    primaryColor: "#FFF9C4",
    secondaryColor: "#F9A825",
    label: "月亮",
  },
  cloud: {
    shape: "cloud",
    primaryColor: "#ECEFF1",
    secondaryColor: "#B0BEC5",
    label: "云",
  },
  rainbow: {
    shape: "rainbow",
    primaryColor: "#E91E63",
    secondaryColor: "#42A5F5",
    label: "彩虹",
  },
  star: {
    shape: "star",
    primaryColor: "#FFD54F",
    secondaryColor: "#FFC107",
    label: "星星",
  },
  bird: {
    shape: "bird",
    primaryColor: "#78909C",
    secondaryColor: "#546E7A",
    label: "鸟",
  },
  fish: {
    shape: "fish",
    primaryColor: "#26C6DA",
    secondaryColor: "#00838F",
    label: "鱼",
  },
  cat: {
    shape: "cat",
    primaryColor: "#FF8A65",
    secondaryColor: "#BF360C",
    label: "猫",
  },
  dog: {
    shape: "dog",
    primaryColor: "#A1887F",
    secondaryColor: "#4E342E",
    label: "狗",
  },
  mountain: {
    shape: "mountain",
    primaryColor: "#78909C",
    secondaryColor: "#546E7A",
    label: "山",
  },
  river: {
    shape: "river",
    primaryColor: "#42A5F5",
    secondaryColor: "#1565C0",
    label: "河",
  },
  ball: {
    shape: "circle",
    primaryColor: "#FDD835",
    secondaryColor: "#F9A825",
    label: "球",
  },
  heart: {
    shape: "circle",
    primaryColor: "#E91E63",
    secondaryColor: "#AD1457",
    label: "爱心",
  },
  seed: {
    shape: "circle",
    primaryColor: "#8D6E63",
    secondaryColor: "#4E342E",
    label: "种子",
  },
  sprout: {
    shape: "flower",
    primaryColor: "#66BB6A",
    secondaryColor: "#2E7D32",
    label: "嫩芽",
  },
  leaf: {
    shape: "flower",
    primaryColor: "#4CAF50",
    secondaryColor: "#1B5E20",
    label: "树叶",
  },
  snow: {
    shape: "circle",
    primaryColor: "#E3F2FD",
    secondaryColor: "#90CAF9",
    label: "雪花",
  },
  rain: {
    shape: "circle",
    primaryColor: "#42A5F5",
    secondaryColor: "#1565C0",
    label: "雨",
  },
  boy: {
    shape: "circle",
    primaryColor: "#42A5F5",
    secondaryColor: "#1565C0",
    label: "男孩",
  },
  girl: {
    shape: "circle",
    primaryColor: "#EC407A",
    secondaryColor: "#AD1457",
    label: "女孩",
  },
  teacher: {
    shape: "circle",
    primaryColor: "#AB47BC",
    secondaryColor: "#6A1B9A",
    label: "老师",
  },
  happy: {
    shape: "circle",
    primaryColor: "#FFEE58",
    secondaryColor: "#F9A825",
    label: "开心",
  },
  sad: {
    shape: "circle",
    primaryColor: "#42A5F5",
    secondaryColor: "#1565C0",
    label: "伤心",
  },
  angry: {
    shape: "circle",
    primaryColor: "#E53935",
    secondaryColor: "#B71C1C",
    label: "生气",
  },
  surprised: {
    shape: "circle",
    primaryColor: "#FFB74D",
    secondaryColor: "#E65100",
    label: "惊讶",
  },
  // Animals
  monkey: {
    shape: "monkey",
    primaryColor: "#8D6E63",
    secondaryColor: "#5D4037",
    label: "猴子",
  },
  rabbit: {
    shape: "rabbit",
    primaryColor: "#F5F5F5",
    secondaryColor: "#E0E0E0",
    label: "兔子",
  },
  bear: {
    shape: "bear",
    primaryColor: "#795548",
    secondaryColor: "#4E342E",
    label: "熊",
  },
  panda: {
    shape: "panda",
    primaryColor: "#FAFAFA",
    secondaryColor: "#212121",
    label: "熊猫",
  },
  penguin: {
    shape: "penguin",
    primaryColor: "#37474F",
    secondaryColor: "#FFB74D",
    label: "企鹅",
  },
  elephant: {
    shape: "elephant",
    primaryColor: "#78909C",
    secondaryColor: "#455A64",
    label: "大象",
  },
  lion: {
    shape: "lion",
    primaryColor: "#FFB74D",
    secondaryColor: "#E65100",
    label: "狮子",
  },
  giraffe: {
    shape: "giraffe",
    primaryColor: "#FFCC80",
    secondaryColor: "#6D4C41",
    label: "长颈鹿",
  },
  frog: {
    shape: "frog",
    primaryColor: "#66BB6A",
    secondaryColor: "#2E7D32",
    label: "青蛙",
  },
  butterfly: {
    shape: "butterfly",
    primaryColor: "#CE93D8",
    secondaryColor: "#AB47BC",
    label: "蝴蝶",
  },
  bee: {
    shape: "bee",
    primaryColor: "#FDD835",
    secondaryColor: "#212121",
    label: "蜜蜂",
  },
  snake: {
    shape: "snake",
    primaryColor: "#66BB6A",
    secondaryColor: "#1B5E20",
    label: "蛇",
  },
  turtle: {
    shape: "turtle",
    primaryColor: "#4CAF50",
    secondaryColor: "#6D4C41",
    label: "乌龟",
  },
  owl: {
    shape: "owl",
    primaryColor: "#8D6E63",
    secondaryColor: "#FFD54F",
    label: "猫头鹰",
  },
  horse: {
    shape: "horse",
    primaryColor: "#8D6E63",
    secondaryColor: "#5D4037",
    label: "马",
  },
  cow: {
    shape: "cow",
    primaryColor: "#FAFAFA",
    secondaryColor: "#212121",
    label: "牛",
  },
  pig: {
    shape: "pig",
    primaryColor: "#F8BBD0",
    secondaryColor: "#E91E63",
    label: "猪",
  },
  chicken: {
    shape: "chicken",
    primaryColor: "#FFF9C4",
    secondaryColor: "#FF8F00",
    label: "鸡",
  },
  banana: {
    shape: "banana",
    primaryColor: "#FDD835",
    secondaryColor: "#F9A825",
    label: "香蕉",
  },
  // Chinese aliases for animals
  猴子: {
    shape: "monkey",
    primaryColor: "#8D6E63",
    secondaryColor: "#5D4037",
    label: "猴子",
  },
  猴: {
    shape: "monkey",
    primaryColor: "#8D6E63",
    secondaryColor: "#5D4037",
    label: "猴",
  },
  兔子: {
    shape: "rabbit",
    primaryColor: "#F5F5F5",
    secondaryColor: "#E0E0E0",
    label: "兔子",
  },
  熊: {
    shape: "bear",
    primaryColor: "#795548",
    secondaryColor: "#4E342E",
    label: "熊",
  },
  熊猫: {
    shape: "panda",
    primaryColor: "#FAFAFA",
    secondaryColor: "#212121",
    label: "熊猫",
  },
  大象: {
    shape: "elephant",
    primaryColor: "#78909C",
    secondaryColor: "#455A64",
    label: "大象",
  },
  狮子: {
    shape: "lion",
    primaryColor: "#FFB74D",
    secondaryColor: "#E65100",
    label: "狮子",
  },
  长颈鹿: {
    shape: "giraffe",
    primaryColor: "#FFCC80",
    secondaryColor: "#6D4C41",
    label: "长颈鹿",
  },
  青蛙: {
    shape: "frog",
    primaryColor: "#66BB6A",
    secondaryColor: "#2E7D32",
    label: "青蛙",
  },
  蝴蝶: {
    shape: "butterfly",
    primaryColor: "#CE93D8",
    secondaryColor: "#AB47BC",
    label: "蝴蝶",
  },
  乌龟: {
    shape: "turtle",
    primaryColor: "#4CAF50",
    secondaryColor: "#6D4C41",
    label: "乌龟",
  },
  马: {
    shape: "horse",
    primaryColor: "#8D6E63",
    secondaryColor: "#5D4037",
    label: "马",
  },
  牛: {
    shape: "cow",
    primaryColor: "#FAFAFA",
    secondaryColor: "#212121",
    label: "牛",
  },
  猪: {
    shape: "pig",
    primaryColor: "#F8BBD0",
    secondaryColor: "#E91E63",
    label: "猪",
  },
  鸡: {
    shape: "chicken",
    primaryColor: "#FFF9C4",
    secondaryColor: "#FF8F00",
    label: "鸡",
  },
  香蕉: {
    shape: "banana",
    primaryColor: "#FDD835",
    secondaryColor: "#F9A825",
    label: "香蕉",
  },
  苹果: {
    shape: "apple",
    primaryColor: "#E53935",
    secondaryColor: "#C62828",
    label: "苹果",
  },
  篮子: {
    shape: "basket",
    primaryColor: "#D7A86E",
    secondaryColor: "#8D6E63",
    label: "篮子",
  },
  花: {
    shape: "flower",
    primaryColor: "#E91E63",
    secondaryColor: "#4CAF50",
    label: "花",
  },
  花朵: {
    shape: "flower",
    primaryColor: "#E91E63",
    secondaryColor: "#4CAF50",
    label: "花朵",
  },
  房子: {
    shape: "house",
    primaryColor: "#FF8A65",
    secondaryColor: "#5D4037",
    label: "房子",
  },
  大树: {
    shape: "tree",
    primaryColor: "#388E3C",
    secondaryColor: "#5D4037",
    label: "大树",
  },
  小鱼: {
    shape: "fish",
    primaryColor: "#26C6DA",
    secondaryColor: "#00838F",
    label: "小鱼",
  },
  小猫: {
    shape: "cat",
    primaryColor: "#FF8A65",
    secondaryColor: "#BF360C",
    label: "小猫",
  },
  太阳: {
    shape: "sun",
    primaryColor: "#FFD54F",
    secondaryColor: "#FF8F00",
    label: "太阳",
  },
  彩虹: {
    shape: "rainbow",
    primaryColor: "#E91E63",
    secondaryColor: "#42A5F5",
    label: "彩虹",
  },
  爪子: {
    shape: "circle",
    primaryColor: "#8D6E63",
    secondaryColor: "#5D4037",
    label: "爪子",
  },
  尾巴: {
    shape: "circle",
    primaryColor: "#8D6E63",
    secondaryColor: "#5D4037",
    label: "尾巴",
  },
  树枝: {
    shape: "tree",
    primaryColor: "#388E3C",
    secondaryColor: "#5D4037",
    label: "树枝",
  },
  森林: {
    shape: "tree",
    primaryColor: "#388E3C",
    secondaryColor: "#2E7D32",
    label: "森林",
  },
};

/**
 * Resolve an item name to an SVG descriptor (shape, colors, label).
 * Falls back to a generic colored circle with the name as label.
 */
export function resolveSvgItem(name: string): SvgItemDescriptor {
  const normalized = name.trim().toLowerCase();
  if (SVG_ITEM_MAP[normalized]) return SVG_ITEM_MAP[normalized];
  // 词表只收了核心名（熊、兔…）；分镜里常写"小熊/一只小兔/小熊乐乐"，
  // 精确匹配落空就画成灰色圆圈。去掉前缀修饰后再查，再按首字兜底。
  const stripped = normalized.replace(/^(一只|一个|一颗|一朵|一条|小小的?|大大的?|小|大)+/, "");
  if (stripped && stripped !== normalized) {
    if (SVG_ITEM_MAP[stripped]) return SVG_ITEM_MAP[stripped];
  }
  const core = stripped || normalized;
  const longest = Object.keys(SVG_ITEM_MAP)
    .filter((key) => key.length >= 2 && /[^\x00-\x7F]/.test(key) && core.includes(key))
    .sort((a, b) => b.length - a.length)[0];
  if (longest) return SVG_ITEM_MAP[longest];
  // 单字别名（兔/猴/狮）：词表按语义收了「兔子/猴子/狮子」，
  // 分镜却常写「小兔」——去掉「小」后只剩一个汉字，前面的包含匹配整条落空。
  if (core.length === 1 && /[^\x00-\x7F]/.test(core)) {
    const byChar = Object.entries(SVG_ITEM_MAP)
      .filter(([, descriptor]) => !!descriptor.label && descriptor.label.includes(core))
      .sort((a, b) => a[1].label.length - b[1].label.length)[0];
    if (byChar) return byChar[1];
  }
  // 词表以英文 id 为键、中文名放在 descriptor.label 里。按 label 再做一次最长匹配，
  // 「苹果」「兔子」「小兔」这类分镜常用写法才不用在键里各抄一份。
  const byLabel = Object.entries(SVG_ITEM_MAP)
    .filter(([, descriptor]) => !!descriptor.label && core.includes(descriptor.label))
    .sort((a, b) => b[1].label.length - a[1].label.length)[0];
  if (byLabel) return byLabel[1];
  if (/[^\x00-\x7F]/.test(core) && SVG_ITEM_MAP[core.charAt(0)]) return SVG_ITEM_MAP[core.charAt(0)];
  // 画不出来时保留名字：无字灰圆既看不出缺了什么，也无法让 QA/人眼归因。
  if (/[^\x00-\x7F]/.test(name)) {
    return {
      shape: "generic",
      primaryColor: "#B0BEC5",
      secondaryColor: "#78909C",
      label: name.trim().slice(0, 4),
    };
  }
  return {
    shape: "generic",
    primaryColor: "#B0BEC5",
    secondaryColor: "#78909C",
    label: name,
  };
}
