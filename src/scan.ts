import { readFile } from 'node:fs/promises';
import type { Config } from './config';
import { ok, send, type Reply } from './http';
import { canonical, items } from './records';

export type Status = 'LEAK' | 'OK' | 'UNSURE' | 'SKIP';

export interface Result {
  status: Status;
  method: string;
  path: string;
  detail: string;
}

interface Operation {
  method: string;
  path: string;
  params: string[];
}

const WRITE_METHODS = ['PATCH', 'PUT', 'DELETE'];

async function loadOperations(spec: string): Promise<Operation[]> {
  const text = /^https?:\/\//.test(spec)
    ? await (await fetch(spec, { signal: AbortSignal.timeout(15_000) })).text()
    : await readFile(spec, 'utf8');
  const document = JSON.parse(text) as { paths?: Record<string, Record<string, unknown>> };
  if (!document.paths) throw new Error(`No "paths" in OpenAPI document ${spec}`);
  return Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.keys(methods)
      .map((method) => method.toUpperCase())
      .filter((method) => method === 'GET' || WRITE_METHODS.includes(method))
      .map((method) => ({ method, path, params: path.match(/\{[^}]+\}/g) ?? [] })),
  );
}

export async function scan(config: Config, options: { writes?: boolean } = {}): Promise<Result[]> {
  const { a, b } = config.tenants;
  if (canonical(a.headers) === canonical(b.headers)) {
    throw new Error('Tenants a and b use the same credentials');
  }

  const operations = await loadOperations(config.spec);
  const ignored = new Set(config.ignore ?? []);
  const results: Result[] = [];
  const key = (op: Operation) => `${op.method} ${op.path}`;
  const add = (status: Status, op: Operation, detail: string) =>
    results.push({ status, method: op.method, path: op.path, detail });

  const tested = operations.filter((op) => {
    if (ignored.has(key(op))) return add('SKIP', op, 'ignored by config'), false;
    if (WRITE_METHODS.includes(op.method) && !options.writes) return false;
    return true;
  });

  const withQuery = (op: Operation, path: string) => {
    const query = config.query?.[key(op)];
    return query ? `${path}?${query}` : path;
  };

  // 1. Lists: two tenants must never receive the same record.
  const readable = { a: false, b: false };
  const listResults = new Map<Operation, [Reply, Reply]>();
  for (const op of tested.filter((o) => o.method === 'GET' && o.params.length === 0)) {
    const path = withQuery(op, op.path);
    const replies: [Reply, Reply] = [
      await send(config.baseUrl, 'GET', path, a),
      await send(config.baseUrl, 'GET', path, b),
    ];
    readable.a ||= ok(replies[0]);
    readable.b ||= ok(replies[1]);
    listResults.set(op, replies);
  }

  // Without this, a broken token would look like perfect isolation.
  for (const name of ['a', 'b'] as const) {
    if (!readable[name]) {
      throw new Error(`Tenant ${name} cannot read any list route. Check baseUrl and credentials.`);
    }
  }

  for (const [op, [forA, forB]] of listResults) {
    if (!ok(forA) || !ok(forB)) {
      add('UNSURE', op, `A got ${forA.status}, B got ${forB.status}`);
      continue;
    }
    const mine = items(forA.body);
    const theirs = items(forB.body);
    const seenByA = new Set(mine.map((item) => item.print));
    const shared = theirs.filter((item) => seenByA.has(item.print));
    if (shared.length) {
      add('LEAK', op, `both tenants receive the same ${shared.length} record(s), e.g. ${shared[0].id}`);
    } else if (!mine.length) {
      add('SKIP', op, 'tenant A has no records with an id here');
    } else {
      add('OK', op, `A sees ${mine.length}, B sees ${theirs.length}, none in common`);
    }
  }

  /** Fills each path parameter with an id that tenant A can list and tenant B cannot. */
  async function findTarget(op: Operation): Promise<string | undefined> {
    const manual = config.targets?.[op.path]?.[0];
    let values: string[] | undefined = manual === undefined ? undefined : [manual].flat();
    let path = op.path;
    for (const [index, param] of op.params.entries()) {
      let value = values?.[index];
      if (!values) {
        const listPath = path.slice(0, path.indexOf(param)).replace(/\/$/, '');
        const forA = await send(config.baseUrl, 'GET', listPath, a);
        if (!ok(forA)) return undefined;
        const forB = await send(config.baseUrl, 'GET', listPath, b);
        const known = new Set(ok(forB) ? items(forB.body).map((item) => item.id) : []);
        value = items(forA.body).find((item) => !known.has(item.id))?.id;
      }
      // "." and ".." would change which URL is requested.
      if (value === undefined || value === '.' || value === '..') return undefined;
      path = path.replace(param, encodeURIComponent(value));
    }
    return path;
  }

  const noTarget = 'no record that only A can list; set "targets" for this route';

  // 2. Single records: tenant B asks for tenant A's ids.
  for (const op of tested.filter((o) => o.method === 'GET' && o.params.length > 0)) {
    const target = await findTarget(op);
    if (!target) {
      add('SKIP', op, noTarget);
      continue;
    }
    const path = withQuery(op, target);
    const owner = await send(config.baseUrl, 'GET', path, a);
    if (!ok(owner)) {
      add('SKIP', op, `tenant A itself got ${owner.status} for ${target}`);
      continue;
    }
    const intruder = await send(config.baseUrl, 'GET', path, b);
    if (intruder.status === 403 || intruder.status === 404) {
      add('OK', op, `B refused (${intruder.status})`);
      continue;
    }
    if (!ok(intruder)) {
      add('UNSURE', op, `B got ${intruder.status}`);
      continue;
    }
    const owned = new Set(items(owner.body).map((item) => item.print));
    const received = items(intruder.body);
    const hasData = owned.size > 0 || (typeof owner.body === 'string' && owner.body !== '');
    if (!hasData) {
      add('SKIP', op, `tenant A's response for ${target} holds no data to look for`);
    } else if (
      canonical(intruder.body) === canonical(owner.body) ||
      received.some((item) => owned.has(item.print))
    ) {
      add('LEAK', op, `B read A's data at ${target} (${intruder.status})`);
    } else if (!received.length) {
      add('OK', op, `B got ${intruder.status} with none of A's data`);
    } else {
      add('UNSURE', op, `B got ${intruder.status} with other content at ${target}; check by hand`);
    }
  }

  // 3. Writes (opt-in). DELETE runs last because a leak destroys the record.
  const writes = tested
    .filter((o) => WRITE_METHODS.includes(o.method))
    .sort((x, y) => WRITE_METHODS.indexOf(x.method) - WRITE_METHODS.indexOf(y.method));
  for (const op of writes) {
    const target = op.params.length ? await findTarget(op) : undefined;
    if (!target) {
      add('SKIP', op, op.params.length ? noTarget : 'writes without a path parameter are not tested');
      continue;
    }
    const before = await send(config.baseUrl, 'GET', target, a);
    const body = op.method === 'DELETE' ? undefined : (config.bodies?.[key(op)] ?? {});
    const attempt = await send(config.baseUrl, op.method, target, b, body);
    const after = await send(config.baseUrl, 'GET', target, a);
    if (ok(before) && (after.status === 404 || (ok(after) && canonical(after.body) !== canonical(before.body)))) {
      add('LEAK', op, `B changed or deleted A's record at ${target}`);
    } else if (attempt.status === 403 || attempt.status === 404) {
      add('OK', op, `B refused (${attempt.status})`);
    } else if (ok(attempt) && items(attempt.body).some((item) => target.endsWith(encodeURIComponent(item.id)))) {
      add('LEAK', op, `B's request was accepted and returned A's record (${attempt.status})`);
    } else if (ok(attempt)) {
      add('UNSURE', op, `accepted (${attempt.status}) but A's record looks unchanged; check by hand`);
    } else {
      add('UNSURE', op, `B got ${attempt.status}; a valid entry in "bodies" may be needed`);
    }
  }

  return results;
}

/** 0 = clean, 1 = leak found, 2 = could not prove isolation. */
export function exitCode(results: Result[]): 0 | 1 | 2 {
  if (results.some((r) => r.status === 'LEAK')) return 1;
  if (results.some((r) => r.status === 'UNSURE')) return 2;
  return results.some((r) => r.status === 'OK') ? 0 : 2;
}
