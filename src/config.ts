import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface Tenant {
  headers: Record<string, string>;
}

export interface Config {
  baseUrl: string;
  /** URL or file path (relative to the config file) of an OpenAPI 3 JSON document. */
  spec: string;
  tenants: { a: Tenant; b: Tenant };
  /** Routes that are public or shared on purpose, e.g. "GET /health". */
  ignore?: string[];
  /** Query strings for routes that need one, e.g. { "GET /search": "q=test" }. */
  query?: Record<string, string>;
  /** Tenant A's path parameter values, for routes the tool cannot discover. */
  targets?: Record<string, (string | string[])[]>;
  /** Request bodies for write tests, e.g. { "PATCH /invoices/{id}": { "note": "x" } }. */
  bodies?: Record<string, unknown>;
}

function expandEnv(value: string): string {
  return value.replace(/\$\{(\w+)\}/g, (_, name: string) => {
    const found = process.env[name];
    if (!found) throw new Error(`Environment variable ${name} is not set`);
    return found;
  });
}

export function loadConfig(file: string): Config {
  const config = JSON.parse(readFileSync(file, 'utf8')) as Config;
  if (!config.baseUrl || !config.spec || !config.tenants?.a?.headers || !config.tenants?.b?.headers) {
    throw new Error('Config needs baseUrl, spec, tenants.a.headers and tenants.b.headers');
  }
  for (const tenant of [config.tenants.a, config.tenants.b]) {
    for (const [name, value] of Object.entries(tenant.headers)) tenant.headers[name] = expandEnv(value);
  }
  if (!/^https?:\/\//.test(config.spec)) config.spec = resolve(dirname(file), config.spec);
  return config;
}
