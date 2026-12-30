/**
 * Strip secrets and control characters from provider error text before it is
 * logged or returned to a client. Different gateways echo wildly different
 * error bodies (sometimes including the Authorization value), so redact both
 * the exact secret we hold and common token shapes.
 */
export function sanitizeLlmError(
  error: unknown,
  secrets: Array<string | undefined | null> = [],
  maxLength = 300,
): string {
  let text =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : error && typeof error === 'object' && 'message' in error
          ? String((error as any).message)
          : String(error ?? '');

  for (const secret of secrets) {
    if (secret && secret.trim()) {
      text = text.split(secret).join('***');
    }
  }

  text = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    .replace(/\bsk-[A-Za-z0-9._-]{6,}/g, 'sk-***')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (text.length > maxLength) {
    text = `${text.slice(0, maxLength)}…`;
  }
  return text || '未知错误';
}
