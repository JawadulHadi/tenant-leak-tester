export interface Item {
  id: string;
  /** Key-order independent form of the whole record, for exact comparison. */
  print: string;
}

/** JSON with sorted keys, so equal data always gives an equal string. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function listIn(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== 'object') return [];
  const object = body as Record<string, unknown>;
  for (const key of ['data', 'items', 'results', 'records']) {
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
    return [{ id: String(id), print: canonical(record) }];
  });
}
