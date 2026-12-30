import type { ConfigService } from '@nestjs/config';
import { resolvePostgresSsl } from '../../src/database/resolve-postgres-ssl';

function config(env: Record<string, unknown>): Pick<ConfigService, 'get'> {
  return { get: ((key: string) => env[key]) as ConfigService['get'] };
}

describe('resolvePostgresSsl', () => {
  it.each([undefined, '', '  ', 'true', 'TRUE', true, 'flase', '0'])(
    'verifies production certificates unless explicitly disabled (%p)',
    (raw) => {
      expect(
        resolvePostgresSsl(config({ NODE_ENV: 'production', DB_SSL_REJECT_UNAUTHORIZED: raw })),
      ).toEqual({ rejectUnauthorized: true });
    },
  );

  it.each(['false', ' FALSE ', false])('allows an explicit production opt-out (%p)', (raw) => {
    expect(
      resolvePostgresSsl(config({ NODE_ENV: 'production', DB_SSL_REJECT_UNAUTHORIZED: raw })),
    ).toEqual({ rejectUnauthorized: false });
  });

  it.each([undefined, 'development', 'test'])(
    'preserves disabled SSL outside production (%p)',
    (nodeEnv) => {
      for (const raw of [undefined, 'true', 'false']) {
        expect(
          resolvePostgresSsl(config({ NODE_ENV: nodeEnv, DB_SSL_REJECT_UNAUTHORIZED: raw })),
        ).toBe(false);
      }
    },
  );
});
