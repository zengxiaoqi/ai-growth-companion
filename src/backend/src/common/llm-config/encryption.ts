import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

/**
 * AES-256-GCM encryption for parent-supplied LLM API keys.
 *
 * Payload format: `v1:<iv base64>:<auth tag base64>:<ciphertext base64>`.
 * The 32-byte key is derived from the configured secret with SHA-256 and a
 * fixed application-scoped context string so the same secret always derives
 * the same key across restarts.
 */
const VERSION = 'v1';
const KEY_CONTEXT = 'lingxi:parent-llm-config:v1:';
const IV_LENGTH = 12; // GCM standard nonce length

export function deriveEncryptionKey(secret: string): Buffer {
  if (!secret || !secret.trim()) {
    throw new Error('LLM config encryption secret is empty');
  }
  return createHash('sha256').update(`${KEY_CONTEXT}${secret}`).digest();
}

export function encryptApiKey(plain: string, secret: string): string {
  const key = deriveEncryptionKey(secret);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64'), tag.toString('base64'), encrypted.toString('base64')].join(
    ':',
  );
}

export function decryptApiKey(payload: string, secret: string): string {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error('Unsupported API key cipher format');
  }
  const key = deriveEncryptionKey(secret);
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const encrypted = Buffer.from(parts[3], 'base64');
  if (iv.length !== IV_LENGTH || tag.length !== 16) {
    throw new Error('Invalid API key cipher payload');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

/** Never expose the key: only the last 4 characters survive. */
export function maskApiKey(plain: string): string {
  if (!plain) return '';
  if (plain.length <= 4) return '****';
  return `****${plain.slice(-4)}`;
}
