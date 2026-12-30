export const THEMES = {
  pattern: '找规律',
  count: '数一数',
  compare: '比多少',
  classify: '找不同类',
  spatial: '空间方位',
  reason: '小小推理家',
} as const;
export type Theme = keyof typeof THEMES;
export const DIFFICULTIES = ['beginner', 'advanced'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];
export interface Icon {
  icon: string;
  name: string;
}
export type Position =
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'topLeft'
  | 'topRight'
  | 'bottomLeft'
  | 'bottomRight';
export type Scene =
  | { type: 'count'; item: Icon; count: number }
  | { type: 'compare'; left: { item: Icon; count: number }; right: { item: Icon; count: number } }
  | { type: 'cards'; items: Icon[] }
  | { type: 'relative_position'; anchor: Icon; item: Icon; position: Position }
  | { type: 'sequence'; items: (Icon | null)[]; target?: Icon };
export interface BrainQuestion {
  questionIndex: number;
  prompt: string;
  speakText: string;
  scene: Scene;
  options: { label: string; icon?: string }[];
  correctIndex: number;
  hint: string;
  skillTags: string[];
}
export const GENERATOR_VERSION = 1;
const fruits: Icon[] = [
  { icon: '🍎', name: '苹果' },
  { icon: '🍌', name: '香蕉' },
  { icon: '🍇', name: '葡萄' },
  { icon: '🍓', name: '草莓' },
  { icon: '🍊', name: '橘子' },
];
const animals: Icon[] = [
  { icon: '🐰', name: '小兔' },
  { icon: '🐻', name: '小熊' },
  { icon: '🐶', name: '小狗' },
  { icon: '🐱', name: '小猫' },
  { icon: '🐸', name: '青蛙' },
];
const vehicles: Icon[] = [
  { icon: '🚗', name: '汽车' },
  { icon: '🚌', name: '公交车' },
  { icon: '✈️', name: '飞机' },
  { icon: '🚲', name: '自行车' },
];
const positions: Record<Position, string> = {
  top: '上面',
  bottom: '下面',
  left: '左边',
  right: '右边',
  topLeft: '左上方',
  topRight: '右上方',
  bottomLeft: '左下方',
  bottomRight: '右下方',
};

/** Versioned deterministic PRNG, not used for security. Snapshots remain authoritative. */
export function generateQuestions(
  theme: Theme,
  difficulty: Difficulty,
  seed: number,
): BrainQuestion[] {
  if (
    !Object.prototype.hasOwnProperty.call(THEMES, theme) ||
    !DIFFICULTIES.includes(difficulty) ||
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed > 0xffffffff
  ) {
    throw new Error('Invalid generation parameters');
  }
  let state = seed >>> 0;
  const rand = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * n);
  };
  const shuffle = <T>(input: readonly T[]): T[] => {
    const result = [...input];
    for (let i = result.length - 1; i > 0; i--) {
      const j = rand(i + 1);
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  };
  const hard = difficulty === 'advanced';
  const size = hard ? 4 : 3;
  const iconOptions = (items: Icon[]) => items.map((i) => ({ label: i.name, icon: i.icon }));
  const numberOptions = (answer: number) =>
    shuffle([
      answer,
      ...shuffle(
        (hard ? [-2, -1, 1, 2, 3] : [-1, 1, 2])
          .map((offset) => answer + offset)
          .filter((i) => i > 0),
      ).slice(0, size - 1),
    ]).map((i) => ({ label: String(i) }));
  return Array.from({ length: 5 }, (_, questionIndex) => {
    let prompt: string;
    let scene: Scene;
    let options: BrainQuestion['options'];
    let answer: string;
    let hint: string;
    let context: string;
    switch (theme) {
      case 'pattern': {
        const pool = shuffle(rand(2) ? fruits : animals);
        const cycle = hard
          ? rand(2)
            ? [pool[0], pool[0], pool[1]]
            : pool.slice(0, 3)
          : pool.slice(0, 2);
        const length = hard ? 6 + rand(3) : 4 + rand(2);
        const items = Array.from({ length }, (_, i) => cycle[i % cycle.length]);
        answer = cycle[length % cycle.length].name;
        scene = { type: 'sequence', items: [...items, null] };
        options = iconOptions(shuffle(pool.slice(0, size)));
        prompt = '接下来应该是哪一个？';
        context = `从左到右：${items.map((i) => i.name).join('、')}。`;
        hint = `每组按${cycle.map((i) => i.name).join('、')}重复。`;
        break;
      }
      case 'count': {
        const pool = [...fruits, ...animals];
        const item = pool[rand(pool.length)];
        const count = hard ? 6 + rand(5) : 2 + rand(4);
        scene = { type: 'count', item, count };
        answer = String(count);
        options = numberOptions(count);
        prompt = `数一数，一共有多少个${item.name}？`;
        context = `画面中的图标是${item.name}。`;
        hint = `逐个点数：${Array.from({ length: count }, (_, i) => i + 1).join('、')}。`;
        break;
      }
      case 'compare': {
        const [a, b] = shuffle(fruits);
        const low = hard ? 5 + rand(4) : 2 + rand(3);
        const high = low + (hard ? 1 + rand(2) : 3 + rand(3));
        const [left, right] = rand(2) ? [low, high] : [high, low];
        const more = rand(2) === 0;
        scene = {
          type: 'compare',
          left: { item: a, count: left },
          right: { item: b, count: right },
        };
        options = [{ label: '左边' }, { label: '右边' }];
        const leftIsMore = left > right;
        answer = leftIsMore === more ? '左边' : '右边';
        prompt = `哪一边的数量更${more ? '多' : '少'}？`;
        context = `左边是${a.name}，右边是${b.name}。`;
        hint = `左边${left}个，右边${right}个，可以一一配对。`;
        break;
      }
      case 'classify': {
        const groups = shuffle([
          { name: '水果', items: fruits },
          { name: '动物', items: animals },
          { name: '交通工具', items: vehicles },
        ]);
        const same = groups[0];
        const odd = shuffle(groups[1].items)[0];
        const items = shuffle([...shuffle(same.items).slice(0, size - 1), odd]);
        scene = { type: 'cards', items };
        options = iconOptions(items);
        answer = odd.name;
        prompt = '哪一个和其他的不是同一类？';
        context = `图卡从左到右是${items.map((i) => i.name).join('、')}。`;
        hint = `其他都是${same.name}，${odd.name}是${groups[1].name}。`;
        break;
      }
      case 'spatial': {
        if (hard && rand(3) === 0) {
          const items = shuffle(fruits);
          const index = rand(items.length);
          const target = items[index];
          scene = { type: 'sequence', items, target };
          answer = String(index + 1);
          options = shuffle([
            answer,
            ...shuffle(['1', '2', '3', '4', '5'].filter((i) => i !== answer)).slice(0, 3),
          ]).map((label) => ({ label }));
          prompt = `从左往右数，${target.name}排在第几个？`;
          context = `从左到右是${items.map((i) => i.name).join('、')}。`;
          hint = '从最左边开始，逐个标上序号。';
        } else {
          const anchor = animals[rand(animals.length)];
          const item = fruits[rand(fruits.length)];
          const keys = (Object.keys(positions) as Position[]).slice(0, hard ? 8 : 4);
          const position = keys[rand(keys.length)];
          scene = { type: 'relative_position', anchor, item, position };
          answer = positions[position];
          options = shuffle([
            answer,
            ...shuffle(keys.filter((p) => p !== position))
              .slice(0, 3)
              .map((p) => positions[p]),
          ]).map((label) => ({ label }));
          prompt = `${item.name}在${anchor.name}的哪个位置？`;
          context = `以画面中的${anchor.name}为中心，辨认${item.name}的位置。`;
          hint = `以画面为准，它在${anchor.name}的${answer}。`;
        }
        break;
      }
      case 'reason': {
        const ordered = shuffle(animals).slice(0, hard ? 3 : 2);
        const tallest = rand(2) === 0;
        prompt = `${ordered
          .slice(0, -1)
          .map((a, i) => `${a.name}比${ordered[i + 1].name}高`)
          .join('，')}，谁最${tallest ? '高' : '矮'}？`;
        answer = ordered[tallest ? 0 : ordered.length - 1].name;
        const cards = shuffle(ordered);
        scene = { type: 'cards', items: cards };
        options = iconOptions(cards);
        context = `图卡是${cards.map((i) => i.name).join('、')}。`;
        hint = `按从高到矮排列：${ordered.map((i) => i.name).join('、')}。`;
        break;
      }
    }
    return {
      questionIndex,
      prompt,
      speakText: `${context}${prompt}选项：${options.map((o) => o.label).join('、')}。`,
      scene,
      options,
      correctIndex: options.findIndex((o) => o.label === answer),
      hint,
      skillTags: ['math', `brain-training:${theme}`],
    };
  });
}
