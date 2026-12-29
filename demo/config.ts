import type { Config } from '../src/config';

export const demoConfig = (url: string): Config => ({
  baseUrl: url,
  spec: `${url}/api-json`,
  tenants: {
    a: { headers: { authorization: 'Bearer token-a' } },
    b: { headers: { authorization: 'Bearer token-b' } },
  },
  ignore: ['GET /health'],
});
