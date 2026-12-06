/**
 * 逐片 CREDITS：声音栈用到的代码与素材出处必须跟着成片走，而不是只留在任务证据里。
 *
 * 落点规则：与成片同目录、同 basename，扩展名换成 `.CREDITS.txt`，
 * 因此 `<cacheKey>.compat.mp4` 的 CREDITS 是 `<cacheKey>.compat.CREDITS.txt`，不会与
 * 同 cacheKey 的原始渲染版互相覆盖。
 */

/** 成片旁的 CREDITS 路径。成片不是 `.mp4` 时直接追加，避免把扩展名拼进文件名中间。 */
export function filmCreditsPath(filmPath: string): string {
  return /\.mp4$/i.test(filmPath) ? filmPath.replace(/\.mp4$/i, '.CREDITS.txt') : `${filmPath}.CREDITS.txt`;
}

/** 证据里的 credits 文本规范化；没有可用文本时返回 null（声音栈没跑过就没有 CREDITS 可写）。 */
export function normalizeFilmCredits(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  return text ? `${text}\n` : null;
}
