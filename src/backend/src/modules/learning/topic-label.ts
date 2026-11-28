const ASCII_SLUG_RE = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i;

function toText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Learner-facing subject label for template copy.
 *
 * Legacy course topics are filename slugs ("character", "craft",
 * "fingerprint"); copying them into Chinese sentences produces
 * "一起来演一演关于character的小故事". Prefer the authored title, then a
 * non-slug topic, and only fall back to neutral copy so a raw slug never
 * reaches a child.
 */
export function resolveTopicLabel(topic: unknown, preferred?: unknown): string {
  const preferredText = toText(preferred);
  if (preferredText && !ASCII_SLUG_RE.test(preferredText)) return preferredText;
  const topicText = toText(topic);
  if (topicText && !ASCII_SLUG_RE.test(topicText)) return topicText;
  return '这个主题';
}

/** True when the value is a raw ASCII slug such as "character" or "soc_103". */
export function isAsciiSlug(value: unknown): boolean {
  const text = toText(value);
  return Boolean(text) && ASCII_SLUG_RE.test(text);
}