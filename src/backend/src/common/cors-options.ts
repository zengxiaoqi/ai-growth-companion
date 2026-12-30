import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

export function resolveCorsOptions(env: NodeJS.ProcessEnv): CorsOptions {
  const allowlist = (env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    origin: (origin, callback) => {
      // CORS 只控制浏览器跨域读取；同源请求和无 Origin 的健康检查不受影响。
      if (!origin) return callback(null, true);
      if (allowlist.length > 0) {
        return callback(null, allowlist.includes(origin));
      }
      return callback(null, env.NODE_ENV !== 'production');
    },
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    credentials: true,
  };
}
