import { readFile } from 'node:fs/promises';
import type { Config } from './config';
import { logIn, ok, refused, send, type Reply, type Tenant } from './http';
import { readList, type Listing } from './pages';
import { canonical, compare, items, listIn, stable, volatileKeys, type Item } from './records';

export type Status = 'LEAK' | 'OK' | 'UNSURE' | 'SKIP';

export interface Result {
  status: Status;
  method: string;
  path: string;
  detail: string;
  /** Set for checks of a role inside tenant A. */
  role?: string;
}

interface Operation {
  method: string;
  path: string;
  params: string[];
}

/** Who sends the request under test: tenant B, or a role inside tenant A. */
interface Actor {
  tenant: Tenant;
  role?: string;
}

/** A request pointed at tenant A's records. */
interface Aim {
  url: string;
  path: string;
  body: unknown;
  /** Tenant A's ids used in the request. */
  ids: Set<string>;
  /** Records those ids belong to, watched for changes. */
  records: string[];
  /** True when tenant B can list one of the ids too. */
  shared: boolean;
}

/** What tenant A sees at a path, to detect changes. */
interface Snapshot {
  path: string;
  status: number;
  items: Item[];
  skip: Set<string>;
  /** The whole response, when it is the same on two reads. */
  whole?: string;
  /** False when some pages were not read. */
  complete: boolean;
}

/** In the order they run: DELETE is last because a leak destroys the record. */
const WRITE_METHODS = ['POST', 'PATCH', 'PUT', 'DELETE'];
const PLACEHOLDER = /\{\{\s*(\/[^{}]*?)\s*\}\}/g;

class Unresolved extends Error {}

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

const hasPlaceholder = (value: unknown) => (JSON.stringify(value) ?? '').search(PLACEHOLDER) >= 0;

const hasContent = (body: unknown) =>
  typeof body === 'string'
    ? body !== ''
    : listIn(body).some((entry) => !entry || typeof entry !== 'object' || Object.keys(entry).length > 0);

/** True when a field such as "projectId" holds one of the ids. */
function refersTo(body: unknown, ids: Set<string>): boolean {
  if (!body || typeof body !== 'object') return false;
  return Object.entries(body).some(
    ([key, value]) => (/.(Id|_id|ID)$/.test(key) && ids.has(String(value))) || refersTo(value, ids),
  );
}

export async function scan(config: Config, options: { writes?: boolean } = {}): Promise<Result[]> {
  const sameCredentials = 'Tenants a and b use the same credentials';
  if (canonical(config.tenants.a) === canonical(config.tenants.b)) throw new Error(sameCredentials);

  const operations = await loadOperations(config.spec);
  const key = (op: Operation) => `${op.method} ${op.path}`;
  const byKey = new Map(operations.map((op) => [key(op), op]));
  const roles = Object.entries(config.roles ?? {});
  for (const [name, role] of roles) {
    // A typo here would otherwise pass silently.
    const unknown = role.denied.find((route) => !byKey.has(route));
    if (unknown) throw new Error(`Role ${name}: "${unknown}" is not in the OpenAPI document`);
  }

  const a = await logIn(config.baseUrl, 'tenant a', config.tenants.a);
  const b = await logIn(config.baseUrl, 'tenant b', config.tenants.b);
  if (canonical(a.headers) === canonical(b.headers)) throw new Error(sameCredentials);
  const intruder: Actor = { tenant: b };

  const results: Result[] = [];
  const add = (status: Status, op: Operation, detail: string, role?: string) =>
    results.push({ status, method: op.method, path: op.path, detail, ...(role ? { role } : {}) });

  /**
   * One of tenant A's records from a list route, preferably one that B cannot list.
   * A role belongs to tenant A, so for a role any of A's records will do.
   */
  async function pick(listPath: string, forRole: boolean): Promise<{ item: Item; shared: boolean } | undefined> {
    const mine = await readList(config, listPath, a);
    if (!ok(mine.reply)) return undefined;
    if (forRole) return mine.items.length ? { item: mine.items[0], shared: false } : undefined;
    const theirs = await readList(config, listPath, b);
    const known = new Set(theirs.items.map((item) => item.id));
    const own = mine.items.find((item) => !known.has(item.id));
    if (own) return { item: own, shared: false };
    // B listing all of A's ids may be the leak itself, so test with one of them anyway.
    if (config.idsPerTenant || !mine.items.length) return undefined;
    return { item: mine.items[0], shared: true };
  }

  const isAimed = (op: Operation) =>
    op.params.length > 0 || hasPlaceholder(config.query?.[key(op)]) || hasPlaceholder(config.bodies?.[key(op)]);

  /** Fills path parameters and {{/list}} placeholders with tenant A's ids. */
  async function aim(op: Operation, forRole: boolean): Promise<Aim | string> {
    const ids = new Set<string>();
    const records: string[] = [];
    let shared = false;

    async function idFrom(listPath: string): Promise<Item> {
      const found = await pick(listPath, forRole);
      // "." and ".." would change which URL is requested.
      if (!found || found.item.id === '.' || found.item.id === '..') {
        throw new Unresolved(`no record that only A can list at ${listPath}`);
      }
      shared ||= found.shared;
      ids.add(found.item.id);
      records.push(`${listPath}/${encodeURIComponent(found.item.id)}`);
      return found.item;
    }

    async function fill(value: unknown, encode: boolean): Promise<unknown> {
      if (typeof value === 'string') {
        const found = [...value.matchAll(PLACEHOLDER)];
        // A placeholder on its own keeps the id's type, so numbers stay numbers.
        if (!encode && found.length === 1 && found[0][0] === value) return (await idFrom(found[0][1])).raw;
        let text = value;
        for (const [whole, listPath] of found) {
          const { id } = await idFrom(listPath);
          text = text.replace(whole, () => (encode ? encodeURIComponent(id) : id));
        }
        return text;
      }
      if (Array.isArray(value)) {
        const filled: unknown[] = [];
        for (const entry of value) filled.push(await fill(entry, encode));
        return filled;
      }
      if (value && typeof value === 'object') {
        const filled: Record<string, unknown> = {};
        for (const [name, entry] of Object.entries(value)) filled[name] = await fill(entry, encode);
        return filled;
      }
      return value;
    }

    try {
      const manual = config.targets?.[op.path]?.[0];
      const values = manual === undefined ? undefined : [manual].flat();
      let path = op.path;
      for (const [index, param] of op.params.entries()) {
        let value = values?.[index];
        if (value === undefined) {
          value = (await idFrom(path.slice(0, path.indexOf(param)).replace(/\/$/, ''))).id;
        } else {
          if (value === '.' || value === '..') throw new Unresolved(`"${value}" cannot be a target`);
          ids.add(value);
        }
        path = path.replace(param, encodeURIComponent(value));
      }
      const query = config.query?.[key(op)];
      const url = query ? `${path}?${await fill(query, true)}` : path;
      const body = await fill(config.bodies?.[key(op)], false);
      return { url, path, body, ids, records, shared };
    } catch (error) {
      if (!(error instanceof Unresolved)) throw error;
      return `${error.message}; set "targets" for this route`;
    }
  }

  /** The actor asks for something of tenant A's and must not receive it. */
  async function checkRecord(op: Operation, actor: Actor) {
    const report = (status: Status, detail: string) => add(status, op, detail, actor.role);
    const who = actor.role ?? 'B';
    const aimed = await aim(op, Boolean(actor.role));
    if (typeof aimed === 'string') return report('SKIP', aimed);
    const { url } = aimed;

    const owner = await send(config.baseUrl, 'GET', url, a);
    if (!ok(owner)) return report('SKIP', `tenant A itself got ${owner.status} for ${url}`);
    const again = await send(config.baseUrl, 'GET', url, a);
    const attempt = await send(config.baseUrl, 'GET', url, actor.tenant);
    if (refused(attempt)) return report('OK', `${who} refused (${attempt.status})`);
    if (!ok(attempt)) return report('UNSURE', `${who} got ${attempt.status}`);

    const mine = items(owner.body);
    const received = items(attempt.body);
    const { same } = compare(mine, received, volatileKeys(mine, items(again.body)));
    const identical = canonical(attempt.body) === canonical(owner.body) && hasContent(owner.body);
    const rawText = (body: unknown) => typeof body === 'string' && body !== '';

    // A denied role that receives what A receives got through, with or without record ids.
    if (same.length || (identical && (actor.role || mine.length || rawText(owner.body)))) {
      report('LEAK', `${who} read A's data at ${url} (${attempt.status})`);
    } else if (identical) {
      report('UNSURE', `${who} got the same response as A at ${url}; it has no record ids`);
    } else if (!mine.length && !rawText(owner.body)) {
      report('SKIP', `tenant A's response for ${url} holds no data to look for`);
    } else if (!received.length && !rawText(attempt.body)) {
      report('OK', `${who} got ${attempt.status} with none of A's data`);
    } else {
      report('UNSURE', `${who} got ${attempt.status} with other content at ${url}; check by hand`);
    }
  }

  async function snapshot(path: string): Promise<Snapshot> {
    const first = await readList(config, path, a);
    const { status, body } = first.reply;
    if (!ok(first.reply)) return { path, status, items: [], skip: new Set(), complete: true };
    const second = await readList(config, path, a);
    const whole = canonical(body) === canonical(second.reply.body) ? canonical(body) : undefined;
    const skip = volatileKeys(first.items, second.items);
    return { path, status, items: first.items, skip, whole, complete: first.complete };
  }

  /** What happened to tenant A's data between the snapshot and now. */
  async function since(before: Snapshot) {
    const now = await readList(config, before.path, a);
    const existed = before.status >= 200 && before.status < 300;
    const created = new Set<string>();
    if (!existed || !ok(now.reply)) {
      return { gone: existed && now.reply.status === 404, changed: false, created, complete: now.complete };
    }
    const current = new Map(now.items.map((item) => [item.id, item.record]));
    const known = new Set(before.items.map((item) => item.id));
    for (const id of current.keys()) if (!known.has(id)) created.add(id);
    const changed = before.items.length
      ? before.items.some(({ id, record }) => {
          const later = current.get(id);
          return !later || stable(later, before.skip) !== stable(record, before.skip);
        })
      : before.whole !== undefined && canonical(now.reply.body) !== before.whole;
    return { gone: false, changed, created, complete: now.complete };
  }

  /** The actor writes to something of tenant A's, then tenant A's data is read back. */
  async function checkWrite(op: Operation, actor: Actor) {
    const report = (status: Status, detail: string) => add(status, op, detail, actor.role);
    const who = actor.role ?? 'B';
    const aimed = isAimed(op);
    if (!actor.role && !aimed) {
      if (op.method !== 'POST') return report('SKIP', 'writes without a path parameter are not tested');
      if (config.bodies?.[key(op)] === undefined) {
        return report('SKIP', 'nothing here points at tenant A; add a "bodies" entry with "{{/route}}"');
      }
    }
    const target = await aim(op, Boolean(actor.role));
    if (typeof target === 'string') return report('SKIP', target);

    // POST /projects/1/tasks or /invoices/1/send: also watch the record above the last segment.
    const parent = /\{[^}]+\}.*\/[^{}/]+$/.test(op.path) ? [target.path.replace(/\/[^/]+$/, '')] : [];
    const before: Snapshot[] = [];
    for (const path of new Set([target.path, ...parent, ...target.records])) {
      before.push(await snapshot(path));
    }

    const body = op.method === 'DELETE' ? undefined : (target.body ?? {});
    const attempt: Reply = await send(config.baseUrl, op.method, target.url, actor.tenant, body);

    const after = [];
    for (const state of before) after.push(await since(state));
    const gone = after.some((state) => state.gone);
    const changed = after.some((state) => state.changed);
    const returned = items(attempt.body);
    const created = new Set(after.flatMap((state) => [...state.created]));
    const appeared =
      op.method === 'POST' &&
      ok(attempt) &&
      (returned.length ? returned.some((item) => created.has(item.id)) : created.size > 0);

    // With ids that repeat per tenant, an id in the response alone does not show whose record it is.
    const sawRecord =
      op.method === 'POST'
        ? !target.shared && refersTo(attempt.body, target.ids)
        : target.shared
          ? before.some((state) => compare(state.items, returned, state.skip).same.length > 0)
          : returned.some((item) => target.ids.has(item.id));

    if (gone || (changed && !refused(attempt))) {
      report('LEAK', `${who} changed or deleted A's data at ${target.url}`);
    } else if (appeared) {
      report('LEAK', `${who} created a record that shows up for A at ${target.url}`);
    } else if (changed) {
      report('UNSURE', `${who} was refused but A's data changed; check by hand`);
    } else if (refused(attempt)) {
      report('OK', `${who} refused (${attempt.status})`);
    } else if (!ok(attempt)) {
      report('UNSURE', `${who} got ${attempt.status}; a valid entry in "bodies" may be needed`);
    } else if (actor.role) {
      report('LEAK', `${who} is not allowed to do this, but got ${attempt.status}`);
    } else if (sawRecord) {
      report('LEAK', `${who}'s request on A's record was accepted (${attempt.status})`);
    } else if (!aimed && before[0]?.status === 200 && before[0].complete && after[0].complete) {
      report('OK', `accepted (${attempt.status}) and nothing new appeared for A`);
    } else {
      report('UNSURE', `accepted (${attempt.status}) but A's data looks unchanged; check by hand`);
    }
  }

  const ignored = new Set(config.ignore ?? []);
  const tested = operations.filter((op) => {
    if (op.method !== 'GET' && !options.writes) return false;
    if (ignored.has(key(op))) return add('SKIP', op, 'ignored by config'), false;
    return true;
  });
  const gets = tested.filter((op) => op.method === 'GET');

  // 1. Lists: two tenants must never receive the same record.
  const readable = { a: false, b: false };
  const listings: { op: Operation; path: string; first: Listing; theirs: Listing; again: Listing }[] = [];
  for (const op of gets.filter((o) => !isAimed(o))) {
    const query = config.query?.[key(op)];
    const path = query ? `${op.path}?${query}` : op.path;
    const first = await readList(config, path, a);
    const theirs = await readList(config, path, b);
    const again = await readList(config, path, a);
    readable.a ||= ok(first.reply);
    readable.b ||= ok(theirs.reply);
    listings.push({ op, path, first, theirs, again });
  }

  // Without this, a broken token would look like perfect isolation.
  for (const name of ['a', 'b'] as const) {
    if (!readable[name]) {
      throw new Error(`Tenant ${name} cannot read any list route. Check baseUrl and credentials.`);
    }
  }

  for (const { op, first, theirs, again } of listings) {
    if (!ok(first.reply) || !ok(theirs.reply)) {
      add('UNSURE', op, `A got ${first.reply.status}, B got ${theirs.reply.status}`);
      continue;
    }
    const mine = first.items;
    const { same, alike } = compare(mine, theirs.items, volatileKeys(mine, again.items));
    const sameResponse =
      canonical(first.reply.body) === canonical(theirs.reply.body) && hasContent(first.reply.body);
    if (same.length) {
      add('LEAK', op, `both tenants receive the same ${same.length} record(s), e.g. ${same[0].id}`);
    } else if (alike.length && !config.idsPerTenant) {
      add('UNSURE', op, `both tenants get id ${alike[0].id} with different content; check by hand, or set "idsPerTenant"`);
    } else if (!mine.length && !theirs.items.length && sameResponse) {
      add('UNSURE', op, 'both tenants receive the same response; it has no record ids');
    } else if (!mine.length) {
      add('SKIP', op, 'tenant A has no records with an id here');
    } else if (!first.complete || !theirs.complete) {
      add('UNSURE', op, 'no overlap, but not every page was read; set "pagination"');
    } else {
      add('OK', op, `A sees ${mine.length}, B sees ${theirs.items.length}, none in common`);
    }
  }

  // 2. Single records and filtered queries: tenant B asks with tenant A's ids.
  for (const op of gets.filter(isAimed)) await checkRecord(op, intruder);

  // 3. Roles inside tenant A.
  const jobs: { op: Operation; actor: Actor }[] = tested
    .filter((op) => op.method !== 'GET')
    .map((op) => ({ op, actor: intruder }));
  for (const [name, role] of roles) {
    const actor: Actor = { role: name, tenant: await logIn(config.baseUrl, `role ${name}`, role) };
    const allowed = listings.filter(({ op }) => !role.denied.includes(key(op)));
    let works = false;
    for (const { path } of allowed) {
      works = ok(await send(config.baseUrl, 'GET', path, actor.tenant));
      if (works) break;
    }
    if (!works) {
      throw new Error(`Role ${name} cannot read any list route. Check its credentials.`);
    }
    for (const route of role.denied) {
      const op = byKey.get(route)!;
      if (op.method === 'GET') await checkRecord(op, actor);
      else if (options.writes) jobs.push({ op, actor });
      else add('SKIP', op, 'needs --writes', name);
    }
  }

  // 4. Writes (opt-in).
  jobs.sort((x, y) => WRITE_METHODS.indexOf(x.op.method) - WRITE_METHODS.indexOf(y.op.method));
  for (const { op, actor } of jobs) await checkWrite(op, actor);

  return results;
}

/** 0 = clean, 1 = leak found, 2 = could not prove isolation. */
export function exitCode(results: Result[]): 0 | 1 | 2 {
  if (results.some((r) => r.status === 'LEAK')) return 1;
  if (results.some((r) => r.status === 'UNSURE')) return 2;
  return results.some((r) => r.status === 'OK') ? 0 : 2;
}
