export const PROCEDURE_FIELDS = [
  'steps',
  'tasks',
  'hints',
  'prompts',
  'suggestions',
  'tools',
  'activities',
] as const;

export type ProcedureField = (typeof PROCEDURE_FIELDS)[number];

export interface ProcedureStep {
  index: number;
  label: string;
  caption?: string;
}

export interface ProcedurePlan {
  steps: ProcedureStep[];
  source: 'explicit' | null;
  field: ProcedureField | null;
  topicTitle: string | null;
}

export const MIN_PROCEDURE_STEPS = 3;
export const MAX_PROCEDURE_STEPS = 6;
const MAX_LABEL_LENGTH = 16;

const PROCEDURE_CONTENT_TYPES: Record<string, Set<string>> = {
  art: new Set(['practice', 'game']),
  science: new Set(['experiment', 'practice']),
};

const TEMPLATE_SUGGESTIONS: Record<string, string[]> = {
  art: ['观察主题的样子', '用简单的线条勾轮廓', '添上主要的细节', '涂上喜欢的颜色'],
  science: ['观察现象', '动手操作', '记录发现', '说说结论'],
};

function toText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function entryLabel(entry: unknown): string {
  if (typeof entry === 'string') return entry.trim();
  if (entry && typeof entry === 'object') {
    const record = entry as Record<string, unknown>;
    const candidate =
      record.label ?? record.name ?? record.title ?? record.text ?? record.step;
    if (typeof candidate === 'string') return candidate.trim();
  }
  return '';
}

export function normalizeProcedureSteps(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const entry of value) {
    const label = entryLabel(entry).replace(/\s+/g, ' ');
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(
      label.length > MAX_LABEL_LENGTH ? `${label.slice(0, MAX_LABEL_LENGTH)}…` : label,
    );
    if (labels.length >= MAX_PROCEDURE_STEPS) break;
  }
  return labels;
}

/**
 * Deterministic step extraction from legacy course JSON. No LLM/network.
 * Fields are probed in priority order; the first field with at least
 * MIN_PROCEDURE_STEPS usable entries wins so a weak field cannot shadow a
 * better one on the same course.
 */
export function buildProcedurePlan(
  data: Record<string, any> | null | undefined,
): ProcedurePlan {
  const items = Array.isArray(data?.content) ? data!.content : [];
  for (const field of PROCEDURE_FIELDS) {
    for (const item of items) {
      const labels = normalizeProcedureSteps((item as Record<string, any>)?.[field]);
      if (labels.length < MIN_PROCEDURE_STEPS) continue;
      return {
        steps: labels.map((label, index) => ({ index: index + 1, label })),
        source: 'explicit',
        field,
        topicTitle: toText((item as Record<string, any>)?.title) || null,
      };
    }
  }
  return { steps: [], source: null, field: null, topicTitle: null };
}

export function isProcedureCourse(
  data: Record<string, any> | null | undefined,
  domain?: string | null,
): boolean {
  const expected = PROCEDURE_CONTENT_TYPES[String(domain || '')];
  if (!expected) return false;
  const items = Array.isArray(data?.content) ? data!.content : [];
  return items.some((item: Record<string, any>) =>
    expected.has(String(item?.type || '')),
  );
}

export function suggestProcedureSteps(domain?: string | null): string[] {
  return TEMPLATE_SUGGESTIONS[String(domain || '')] ?? [];
}