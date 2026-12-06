/**
 * "会被念出来的文本"的唯一归一化。
 *
 * 课程包里 keywords/questions/narration 有时是对象（{word, pinyin}、{question, options...}），
 * 直接 String() 会渲染成 "[object Object]"；空白也要压成单空格——TTS 拿到的是归一化后的文本，
 * 所以旁白回环的期望文本、字幕时间轴的输入都必须走同一个函数，否则门禁会把归一化差异
 * 误判成"旁白念错了"。
 */
export function toText(value: unknown, fallback = ''): string {
  if (value == null) return fallback;
  let source: unknown = value;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const picked = Array.isArray(value)
      ? value[0]
      : [
          'text',
          'word',
          'keyword',
          'term',
          'label',
          'name',
          'question',
          'sentence',
          'instruction',
          'prompt',
          'title',
        ]
          .map((key) => record[key])
          .find((candidate) => typeof candidate === 'string' && candidate.trim());
    if (picked == null || typeof picked === 'object') return fallback;
    source = picked;
  }
  const text = String(source).replace(/\s+/g, ' ').trim();
  return text || fallback;
}
