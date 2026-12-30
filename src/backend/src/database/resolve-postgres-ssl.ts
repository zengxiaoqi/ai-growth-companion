import type { ConfigService } from '@nestjs/config';

export function resolvePostgresSsl(
  configService: Pick<ConfigService, 'get'>,
): false | { rejectUnauthorized: boolean } {
  if (configService.get<string>('NODE_ENV') !== 'production') return false;

  // 只有显式 false 才关闭校验；空值或拼写错误保持安全默认值。
  const raw = configService.get<string>('DB_SSL_REJECT_UNAUTHORIZED');
  return { rejectUnauthorized: String(raw).trim().toLowerCase() !== 'false' };
}
