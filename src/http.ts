import type { Identity } from './config';

export interface Tenant {
  headers: Record<string, string>;
}

export interface Reply {
  status: number;
  /** Parsed JSON when the body is JSON, otherwise the raw text. */
  body: unknown;
  /** The Link response header, used for pagination. */
  link?: string;
}

export const ok = (reply: Reply) => reply.status >= 200 && reply.status < 300;
export const refused = (reply: Reply) => reply.status === 403 || reply.status === 404;

/** Reads "a.b.c" from a parsed JSON value. */
export function dig(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>(
    (node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined),
    value,
  );
}

export async function send(
  baseUrl: string,
  method: string,
  path: string,
  tenant: Tenant,
  body?: unknown,
): Promise<Reply> {
  const headers: Record<string, string> = { ...tenant.headers };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(baseUrl.replace(/\/$/, '') + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    // Never follow a redirect: it could carry the tenant's credentials to another host.
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  const link = response.headers.get('link') ?? undefined;
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text), link };
  } catch {
    return { status: response.status, body: text, link };
  }
}

/** Turns configured credentials into request headers, logging in first when asked to. */
export async function logIn(baseUrl: string, name: string, identity: Identity): Promise<Tenant> {
  const headers: Record<string, string> = { ...identity.headers };
  const login = identity.login;
  if (!login) return { headers };

  const url = /^https?:\/\//.test(login.path) ? login.path : baseUrl.replace(/\/$/, '') + login.path;
  const response = await fetch(url, {
    method: login.method ?? 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(login.body),
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  // A redirect after a successful login is normal for cookie sessions.
  if (response.status >= 400) throw new Error(`Login for ${name} failed with ${response.status}`);

  if (login.token) {
    const token = dig(await response.json().catch(() => undefined), login.token);
    if (typeof token !== 'string' || !token) {
      throw new Error(`Login for ${name}: no token at "${login.token}" in the response`);
    }
    headers[(login.header ?? 'authorization').toLowerCase()] = (login.prefix ?? 'Bearer ') + token;
  } else {
    const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]);
    if (!cookies.length) throw new Error(`Login for ${name} set no cookie; set "login.token"`);
    headers.cookie = cookies.join('; ');
  }
  return { headers };
}
