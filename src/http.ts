import type { Tenant } from './config';

export interface Reply {
  status: number;
  /** Parsed JSON when the body is JSON, otherwise the raw text. */
  body: unknown;
}

export const ok = (reply: Reply) => reply.status >= 200 && reply.status < 300;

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
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    return { status: response.status, body: text };
  }
}
