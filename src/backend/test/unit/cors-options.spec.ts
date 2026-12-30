import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import { resolveCorsOptions } from '../../src/common/cors-options';

describe('resolveCorsOptions', () => {
  function app(env: NodeJS.ProcessEnv) {
    const adapter = new ExpressAdapter();
    adapter.enableCors(resolveCorsOptions(env));
    adapter.getInstance().all('/api/check', (_req, res) => res.json({ ok: true }));
    return adapter.getInstance();
  }

  it.each([undefined, '', ' ,  , '])(
    'does not grant credentialed cross-origin reads in production with allowlist %p',
    async (origins) => {
      const server = app({ NODE_ENV: 'production', CORS_ORIGINS: origins });
      const response = await request(server)
        .get('/api/check')
        .set('Origin', 'https://untrusted.example')
        .expect(200);
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.headers['access-control-allow-credentials']).toBeUndefined();

      const preflight = await request(server)
        .options('/api/check')
        .set('Origin', 'https://untrusted.example')
        .set('Access-Control-Request-Method', 'POST');
      expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
      expect(preflight.headers['access-control-allow-credentials']).toBeUndefined();
    },
  );

  it.each(['production', 'development'])(
    'matches only exact allowlisted origins in %s',
    async (nodeEnv) => {
      const server = app({
        NODE_ENV: nodeEnv,
        CORS_ORIGINS: ' https://first.example, ,https://second.example ',
      });
      for (const origin of ['https://first.example', 'https://second.example']) {
        const response = await request(server)
          .options('/api/check')
          .set('Origin', origin)
          .set('Access-Control-Request-Method', 'POST')
          .expect(204);
        expect(response.headers['access-control-allow-origin']).toBe(origin);
        expect(response.headers['access-control-allow-credentials']).toBe('true');
        expect(response.headers['access-control-allow-methods']).toContain('POST');
      }
      const response = await request(server)
        .get('/api/check')
        .set('Origin', 'https://first.example.untrusted.example')
        .expect(200);
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    },
  );

  it('keeps requests working without CORS permission (same-origin proxy and health checks)', async () => {
    const server = app({ NODE_ENV: 'production' });
    await request(server).get('/api/check').expect(200, { ok: true });
    // 浏览器同源 POST 也可能携带 Origin；CORS 拒绝授权不能拒绝业务请求。
    const response = await request(server)
      .post('/api/check')
      .set('Host', 'app.example')
      .set('Origin', 'https://app.example')
      .expect(200, { ok: true });
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('preserves open CORS in development without a whitelist', async () => {
    const response = await request(app({ NODE_ENV: 'development' }))
      .get('/api/check')
      .set('Origin', 'http://localhost:5173')
      .expect(200);
    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(response.headers['access-control-allow-credentials']).toBe('true');
  });

  it('does not interpret a wildcard entry as permission to reflect any origin', async () => {
    const response = await request(app({ NODE_ENV: 'production', CORS_ORIGINS: '*' }))
      .get('/api/check')
      .set('Origin', 'https://untrusted.example')
      .expect(200);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});
