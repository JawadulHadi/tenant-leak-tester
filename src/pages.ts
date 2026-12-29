import type { Config } from './config';
import { dig, ok, send, type Reply, type Tenant } from './http';
import { items, LIST_KEYS, type Item } from './records';

export interface Listing {
  /** The first page. */
  reply: Reply;
  /** Records from every page that was read. */
  items: Item[];
  /** False when the API has more pages that were not read. */
  complete: boolean;
}

/**
 * Turns a "next page" link into a path under baseUrl.
 * Returns null for any other place, so credentials are never sent there.
 */
function pathUnderBase(config: Config, current: string, next: string): string | null {
  const root = new URL(config.baseUrl).href.replace(/\/$/, '');
  const url = new URL(next, root + current);
  return url.href.startsWith(`${root}/`) ? url.href.slice(root.length) : null;
}

function withParam(current: string, name: string, value: string): string {
  const url = new URL(current, 'http://placeholder');
  url.searchParams.set(name, value);
  return url.pathname + url.search;
}

const isList = (body: unknown) =>
  Array.isArray(body) ||
  Boolean(body && typeof body === 'object' && LIST_KEYS.some((key) => key in (body as object)));

/** True when the response says more records exist after this page. */
function saysMore(body: unknown, page: number): boolean {
  return ['', 'meta.', 'pagination.', 'pageInfo.'].some(
    (at) =>
      ['hasMore', 'has_more', 'hasNextPage'].some((key) => dig(body, at + key) === true) ||
      ['nextCursor', 'next_cursor'].some((key) => Boolean(dig(body, at + key))) ||
      Number(dig(body, `${at}totalPages`) ?? 0) > page,
  );
}

/** The next page's path, undefined when this is the last page, null when it cannot be followed. */
function nextPath(config: Config, current: string, reply: Reply, page: number): string | null | undefined {
  const header = reply.link?.match(/<([^>]+)>\s*;[^,]*\brel="?next"?/)?.[1];
  if (header) return pathUnderBase(config, current, header);

  // Only lists: a single record may have an unrelated "next" field.
  for (const at of isList(reply.body) ? ['next', 'links.next'] : []) {
    const link = dig(reply.body, at);
    if (typeof link === 'string' && /^(https?:\/\/|\/|\?)/.test(link)) {
      return pathUnderBase(config, current, link);
    }
  }

  const pagination = config.pagination;
  if (pagination && isList(reply.body)) {
    if (pagination.next) {
      const cursor = dig(reply.body, pagination.next);
      if (typeof cursor === 'string' && cursor) return withParam(current, pagination.param, cursor);
      if (typeof cursor === 'number') return withParam(current, pagination.param, String(cursor));
    } else {
      return items(reply.body).length ? withParam(current, pagination.param, String(page + 1)) : undefined;
    }
  }

  return saysMore(reply.body, page) ? null : undefined;
}

/** Reads a list route and every page after it. */
export async function readList(config: Config, path: string, tenant: Tenant): Promise<Listing> {
  const reply = await send(config.baseUrl, 'GET', path, tenant);
  if (!ok(reply)) return { reply, items: [], complete: true };

  const found = new Map<string, Item>();
  const maxPages = config.pagination?.maxPages ?? 50;
  let current = reply;
  let currentPath = path;
  for (let page = 1; ; page++) {
    const before = found.size;
    const received = items(current.body);
    for (const item of received) found.set(item.id, item);
    // A page with nothing new: the parameter is ignored, or the API is repeating itself.
    if (page > 1 && received.length && found.size === before) {
      return { reply, items: [...found.values()], complete: !saysMore(current.body, page) };
    }

    const next = nextPath(config, currentPath, current, page);
    if (next === undefined) return { reply, items: [...found.values()], complete: true };
    if (next === null || page >= maxPages) break;

    current = await send(config.baseUrl, 'GET', next, tenant);
    if (!ok(current)) break;
    currentPath = next;
  }
  return { reply, items: [...found.values()], complete: false };
}
