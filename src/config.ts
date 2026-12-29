import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface Login {
  /** Path under baseUrl, or a full URL for a separate login server. */
  path: string;
  body: unknown;
  /** Defaults to POST. */
  method?: string;
  /** Where the token is in the JSON response, e.g. "data.accessToken". Without it, cookies are used. */
  token?: string;
  /** Header that carries the token. Defaults to "authorization". */
  header?: string;
  /** Text before the token. Defaults to "Bearer ". */
  prefix?: string;
}

/** Ready-made headers, a login request, or both. */
export interface Identity {
  headers?: Record<string, string>;
  login?: Login;
}

export interface Role extends Identity {
  /** Routes this tenant A user must not be able to use, e.g. "DELETE /invoices/{id}". */
  denied: string[];
}

export interface Pagination {
  /** Query parameter for the page number or the cursor, e.g. "page" or "cursor". */
  param: string;
  /** Where the next cursor is in the response, e.g. "meta.nextCursor". Without it, pages are numbered. */
  next?: string;
  /** Defaults to 50. */
  maxPages?: number;
}

export interface Config {
  baseUrl: string;
  /** URL or file path (relative to the config file) of an OpenAPI 3 JSON document. */
  spec: string;
  tenants: { a: Identity; b: Identity };
  /** Lower-privilege users inside tenant A. */
  roles?: Record<string, Role>;
  /** Routes that are public or shared on purpose, e.g. "GET /health". */
  ignore?: string[];
  /** Query strings for routes that need one, e.g. { "GET /search": "projectId={{/projects}}" }. */
  query?: Record<string, string>;
  /** Tenant A's path parameter values, for routes the tool cannot discover. */
  targets?: Record<string, (string | string[])[]>;
  /** Request bodies for write tests. "{{/projects}}" becomes one of tenant A's ids from that list. */
  bodies?: Record<string, unknown>;
  pagination?: Pagination;
  /** Set when each tenant numbers records from 1, so equal ids do not mean equal records. */
  idsPerTenant?: boolean;
}

/** Replaces ${NAME} with the environment variable, anywhere inside a value. */
function expandEnv<T>(value: T): T {
  if (typeof value === 'string') {
    return value.replace(/\$\{(\w+)\}/g, (_, name: string) => {
      const found = process.env[name];
      if (!found) throw new Error(`Environment variable ${name} is not set`);
      return found;
    }) as T;
  }
  if (Array.isArray(value)) return value.map(expandEnv) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandEnv(v)])) as T;
  }
  return value;
}

export function loadConfig(file: string): Config {
  const config = JSON.parse(readFileSync(file, 'utf8')) as Config;
  const usable = (identity?: Identity) => Boolean(identity?.headers || identity?.login?.path);
  if (!config.baseUrl || !config.spec || !usable(config.tenants?.a) || !usable(config.tenants?.b)) {
    throw new Error('Config needs baseUrl, spec, and "headers" or "login" for tenants a and b');
  }
  for (const [name, role] of Object.entries(config.roles ?? {})) {
    if (!usable(role) || !Array.isArray(role.denied) || !role.denied.length) {
      throw new Error(`Role ${name} needs "headers" or "login", and a list of "denied" routes`);
    }
  }
  if (config.pagination && !config.pagination.param) throw new Error('"pagination" needs "param"');
  config.tenants = expandEnv(config.tenants);
  if (config.roles) config.roles = expandEnv(config.roles);
  if (!/^https?:\/\//.test(config.spec)) config.spec = resolve(dirname(file), config.spec);
  return config;
}
