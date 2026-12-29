export interface Item {
  id: string;
  /** The id as the API sent it, so numbers stay numbers in request bodies. */
  raw: string | number;
  record: Record<string, unknown>;
}

const ID_KEYS = ['id', '_id', 'uuid'];
export const LIST_KEYS = ['data', 'items', 'results', 'records'];

/** JSON with sorted keys, so equal data always gives an equal string. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function listIn(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== 'object') return [];
  const object = body as Record<string, unknown>;
  for (const key of LIST_KEYS) {
    if (object[key] && typeof object[key] === 'object') return listIn(object[key]);
  }
  return [object];
}

/** Top-level records that have an id. Nested objects are left out on purpose. */
export function items(body: unknown): Item[] {
  return listIn(body).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const record = entry as Record<string, unknown>;
    const id = record.id ?? record._id ?? record.uuid;
    if (typeof id !== 'string' && typeof id !== 'number') return [];
    return [{ id: String(id), raw: id, record }];
  });
}

/** Fields that differ between two identical requests, such as timestamps and signed URLs. */
export function volatileKeys(first: Item[], second: Item[]): Set<string> {
  const again = new Map(second.map((item) => [item.id, item.record]));
  const keys = new Set<string>();
  for (const { id, record } of first) {
    const other = again.get(id);
    if (!other) continue;
    for (const key of new Set([...Object.keys(record), ...Object.keys(other)])) {
      if (canonical(record[key]) !== canonical(other[key])) keys.add(key);
    }
  }
  return keys;
}

/** A record without the fields that change on their own. */
export function stable(record: Record<string, unknown>, skip: Set<string>): string {
  return canonical(Object.fromEntries(Object.entries(record).filter(([key]) => !skip.has(key))));
}

/**
 * Looks for `mine` among `theirs`.
 * `same`: the same record. `alike`: the same id with different content, which proves nothing either way.
 */
export function compare(mine: Item[], theirs: Item[], skip: Set<string>): { same: Item[]; alike: Item[] } {
  const byId = new Map(mine.map((item) => [item.id, item.record]));
  const same: Item[] = [];
  const alike: Item[] = [];
  for (const item of theirs) {
    const record = byId.get(item.id);
    if (!record) continue;
    // An id alone is not enough to call two records equal once other fields are set aside.
    const comparable = Object.keys(item.record).some((key) => !ID_KEYS.includes(key) && !skip.has(key));
    const equal =
      canonical(record) === canonical(item.record) ||
      (comparable && stable(record, skip) === stable(item.record, skip));
    (equal ? same : alike).push(item);
  }
  return { same, alike };
}
