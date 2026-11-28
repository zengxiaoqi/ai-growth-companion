import { buildFallbackRoleplayTurns } from './lesson-scene';

/**
 * Derives the domain output modules (roleplay / drawing / experiment / writing)
 * from a legacy course JSON's `content` blocks.
 *
 * Default courses never author these modules, so lesson assembly used to fall
 * back to generic templates keyed on the filename slug. These builders give the
 * fallback a real, course-specific basis: scene lines, quiz questions, tracing
 * characters, materials and result text that the JSON already ships.
 */

interface ContentModuleInput {
  title: string;
  content?: any[];
}

function toText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function firstSentence(value: unknown, maxLength = 60): string {
  const text = toText(value).replace(/\s+/g, ' ');
  if (!text) return '';
  const cut = text.split(/[。！？!?；;\n]/).map((part) => part.trim()).find(Boolean) || text;
  return cut.length > maxLength ? `${cut.slice(0, maxLength)}…` : cut;
}

function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === 'string') return entry.trim();
      if (entry && typeof entry === 'object') {
        const record = entry as Record<string, unknown>;
        return toText(record.名称 ?? record.name ?? record.label ?? record.title ?? record.text);
      }
      return '';
    })
    .filter(Boolean);
}

function uniquePush(target: string[], value: string): void {
  if (value && !target.includes(value)) target.push(value);
}

function scenarioTurns(content: any[]): Record<string, any>[] {
  const turns: Record<string, any>[] = [];
  for (const item of content) {
    const scenarios = Array.isArray(item?.scenarios) ? item.scenarios : [];
    for (const entry of scenarios) {
      if (!entry || typeof entry !== 'object') continue;
      const scene = toText(entry.场景 ?? entry.scene ?? entry.situation ?? entry.name ?? entry.title);
      const line = toText(entry.台词 ?? entry.line ?? entry.script ?? entry.text ?? entry.response);
      if (!scene || !line) continue;
      turns.push({
        speaker: '小伙伴',
        text: `如果遇到“${scene}”，你会怎么说？`,
        childLine: line,
        keywords: [line],
        options: [line, '再听一次'],
      });
    }
  }
  return turns;
}

function questionTurns(content: any[]): Record<string, any>[] {
  const turns: Record<string, any>[] = [];
  for (const item of content) {
    const questions = Array.isArray(item?.questions) ? item.questions : [];
    for (const raw of questions) {
      if (!raw || typeof raw !== 'object') continue;
      const question = toText(raw.q ?? raw.question);
      const options = (Array.isArray(raw.options) ? raw.options : [])
        .map((option: unknown) => String(option ?? '').trim())
        .filter(Boolean);
      if (!question || options.length < 2) continue;
      const answer = raw.answer;
      const correctIndex =
        typeof answer === 'number' ? answer : options.indexOf(toText(answer));
      if (correctIndex < 0 || correctIndex >= options.length) continue;
      const correct = options[correctIndex];
      const distractors = options.filter((option: string) => option !== correct).slice(0, 2);
      turns.push({
        speaker: '小伙伴',
        text: question,
        childLine: correct,
        keywords: [correct],
        options: [correct, ...distractors],
      });
    }
  }
  return turns;
}

export function deriveRoleplayModuleFromContent(input: ContentModuleInput): Record<string, any> | null {
  const content = Array.isArray(input.content) ? input.content.filter(Boolean) : [];
  const label = toText(input.title);
  const turns: Record<string, any>[] = [];
  const seen = new Set<string>();
  for (const turn of [...scenarioTurns(content), ...questionTurns(content)]) {
    if (seen.has(turn.text)) continue;
    seen.add(turn.text);
    turns.push(turn);
    if (turns.length >= 5) break;
  }
  if (turns.length === 0) return null;

  // A one-turn roleplay is too thin to perform; top up with neutral opener
  // lines authored against the course title (never the filename slug).
  for (const filler of buildFallbackRoleplayTurns(label)) {
    if (turns.length >= 3) break;
    if (seen.has(filler.text)) continue;
    seen.add(filler.text);
    turns.push(filler);
  }

  const firstScenario = content
    .flatMap((item) => (Array.isArray(item?.scenarios) ? item.scenarios : []))
    .map((entry: any) => toText(entry?.场景 ?? entry?.scene ?? entry?.situation))
    .find(Boolean);

  return {
    title: `${label} 情景表演`,
    scenario: firstScenario
      ? `《${label}》小剧场：${firstScenario}`
      : `一起来演一演《${label}》里的小故事`,
    roles: [
      { id: 'partner', name: '小伙伴' },
      { id: 'child', name: '我' },
    ],
    turns: turns.slice(0, 5),
    minTurns: Math.min(3, turns.length),
  };
}

export function deriveDrawingModuleFromContent(input: ContentModuleInput): Record<string, any> | null {
  const content = Array.isArray(input.content) ? input.content.filter(Boolean) : [];
  const label = toText(input.title);
  const hints: string[] = [];
  let prompt = '';

  for (const item of content) {
    for (const hint of toStringList(item?.hints)) uniquePush(hints, hint);

    if (!prompt) {
      const examples = Array.isArray(item?.examples) ? item.examples : [];
      const exampleKeys = examples
        .map((entry: any) =>
          entry && typeof entry === 'object' && !Array.isArray(entry)
            ? Object.keys(entry)[0]
            : '',
        )
        .filter(Boolean)
        .slice(0, 3);
      if (exampleKeys.length > 0) {
        prompt = `画一画：${exampleKeys.join('、')}`;
      }
    }

    if (!prompt) {
      const tasks = toStringList(item?.tasks);
      if (tasks.length > 0) prompt = `动手做一做：${tasks.slice(0, 3).join('、')}`;
    }

    if (!prompt) {
      const text = firstSentence(item?.text);
      if (text) prompt = text;
    }
  }

  if (hints.length > 0) prompt = hints[0] || prompt;
  if (!prompt) return null;

  return {
    title: `${label} 创意画`,
    prompt,
    ...(hints.length > 1 ? { checklist: hints.slice(1, 4) } : {}),
  };
}

export function deriveExperimentModuleFromContent(
  input: ContentModuleInput,
): Record<string, any> | null {
  const content = Array.isArray(input.content) ? input.content.filter(Boolean) : [];
  const label = toText(input.title);

  for (const item of content) {
    const materials = toStringList(item?.materials);
    const steps = toStringList(item?.steps);
    if (steps.length === 0) continue;
    const result = toText(item?.result ?? item?.conclusion);
    const targets = materials.slice(0, 3);

    return {
      title: label.includes('实验') ? label : `${label} 小实验`,
      question: `猜一猜：${toText(item?.title) || label}会有什么发现？`,
      materials,
      steps: steps.slice(0, 4).map((step) => ({
        instruction: step,
        action: 'tap_target',
        ...(targets.length > 0 ? { targets } : {}),
        reveal: result || '仔细看看发生了什么变化',
      })),
      conclusion: result || `今天我们发现了${label}的小秘密`,
    };
  }

  return null;
}

export function deriveWritingModuleFromContent(input: ContentModuleInput): Record<string, any> | null {
  const content = Array.isArray(input.content) ? input.content.filter(Boolean) : [];
  const label = toText(input.title);
  const tracingItems: string[] = [];

  for (const item of content) {
    for (const entry of toStringList(item?.tracing)) uniquePush(tracingItems, entry);

    if (Array.isArray(item?.characters)) {
      for (const character of item.characters) {
        uniquePush(tracingItems, toText(character?.char));
      }
    }

    const template = toText(item?.template);
    if (template) {
      for (const entry of template.split(/[、，,;；\s]+/)) uniquePush(tracingItems, entry);
    }

    if (Array.isArray(item?.examples)) {
      for (const example of item.examples) {
        const key =
          example && typeof example === 'object' && !Array.isArray(example)
            ? Object.keys(example)[0]
            : '';
        const digit = key?.match(/\d/)?.[0];
        if (digit) uniquePush(tracingItems, digit);
      }
    }

    if (tracingItems.length >= 6) break;
  }

  if (tracingItems.length === 0) return null;

  return {
    title: `${label} 描红练习`,
    tracingItems: tracingItems.slice(0, 6),
  };
}