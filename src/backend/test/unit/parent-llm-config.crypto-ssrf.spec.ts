import {
  decryptApiKey,
  encryptApiKey,
  maskApiKey,
} from '../../src/common/llm-config/encryption';
import { sanitizeLlmError } from '../../src/common/llm-config/sanitize';
import {
  isBlockedIpAddress,
  validateExternalHttpsUrl,
  type DnsLookup,
} from '../../src/common/llm-config/ssrf';

describe('parent LLM config encryption', () => {
  const secret = 'unit-test-encryption-secret';

  it('round-trips an API key through AES-256-GCM', () => {
    const plain = 'sk-test-1234567890abcdef';
    const cipher = encryptApiKey(plain, secret);
    expect(cipher).toMatch(/^v1:/);
    expect(cipher).not.toContain(plain);
    expect(decryptApiKey(cipher, secret)).toBe(plain);
  });

  it('uses a fresh IV so identical keys encrypt differently', () => {
    const a = encryptApiKey('sk-same-key', secret);
    const b = encryptApiKey('sk-same-key', secret);
    expect(a).not.toBe(b);
    expect(decryptApiKey(a, secret)).toBe('sk-same-key');
    expect(decryptApiKey(b, secret)).toBe('sk-same-key');
  });

  it('rejects tampered ciphertext or the wrong secret', () => {
    const cipher = encryptApiKey('sk-secret-value', secret);
    const parts = cipher.split(':');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => decryptApiKey(parts.join(':'), secret)).toThrow();
    expect(() => decryptApiKey(cipher, 'other-secret')).toThrow();
  });

  it('masks all but the last four characters', () => {
    expect(maskApiKey('sk-1234567890abcd')).toBe('****abcd');
    expect(maskApiKey('abc')).toBe('****');
    expect(maskApiKey('')).toBe('');
  });

  it('sanitizes provider error text without leaking secrets', () => {
    const key = 'sk-live-supersecretvalue';
    const raw = `Incorrect API key provided: ${key}. Authorization: Bearer ${key}`;
    const sanitized = sanitizeLlmError(new Error(raw), [key]);
    expect(sanitized).not.toContain(key);
    expect(sanitized).toContain('***');
  });
});

describe('parent LLM config SSRF validation', () => {
  const publicLookup: DnsLookup = async () => [{ address: '8.8.8.8', family: 4 }];
  const privateLookup: DnsLookup = async () => [{ address: '10.1.2.3', family: 4 }];

  it.each([
    'http://api.example.com/v1',
    'ftp://api.example.com/v1',
    'https://localhost/v1',
    'https://foo.localhost/v1',
    'https://metadata.google.internal/v1',
    'https://127.0.0.1/v1',
    'https://10.0.0.5/v1',
    'https://172.16.1.1/v1',
    'https://192.168.1.10/v1',
    'https://169.254.169.254/latest',
    'https://100.100.100.200/latest',
    'https://[::1]/v1',
    'https://[::ffff:127.0.0.1]/v1',
    'https://[fd00::1]/v1',
    'https://[fe80::1]/v1',
    'https://user:pass@api.example.com/v1',
    'https://api.example.com/v1?x=1',
  ])('rejects %s', async (url) => {
    await expect(validateExternalHttpsUrl(url, publicLookup)).rejects.toThrow();
  });

  it('rejects a hostname that resolves to a private address', async () => {
    await expect(validateExternalHttpsUrl('https://api.example.com/v1', privateLookup)).rejects.toThrow();
  });

  it('rejects when any resolved address is private', async () => {
    const mixed: DnsLookup = async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '192.168.0.1', family: 4 },
    ];
    await expect(validateExternalHttpsUrl('https://api.example.com/v1', mixed)).rejects.toThrow();
  });

  it('rejects unresolvable hostnames', async () => {
    const failing: DnsLookup = async () => {
      throw new Error('ENOTFOUND');
    };
    await expect(validateExternalHttpsUrl('https://nope.example.com/v1', failing)).rejects.toThrow();
  });

  it('accepts a public https host and strips trailing slashes', async () => {
    await expect(
      validateExternalHttpsUrl('https://api.example.com/v1/', publicLookup),
    ).resolves.toBe('https://api.example.com/v1');
    await expect(validateExternalHttpsUrl('https://8.8.8.8/v1', publicLookup)).resolves.toBe(
      'https://8.8.8.8/v1',
    );
  });

  it('classifies IP ranges', () => {
    expect(isBlockedIpAddress('127.0.0.1')).toBe(true);
    expect(isBlockedIpAddress('169.254.169.254')).toBe(true);
    expect(isBlockedIpAddress('8.8.8.8')).toBe(false);
    expect(isBlockedIpAddress('::1')).toBe(true);
    expect(isBlockedIpAddress('2606:4700:4700::1111')).toBe(false);
  });
});
