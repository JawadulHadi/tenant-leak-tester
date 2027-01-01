import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import { test } from 'node:test';
import type { Config } from '../src/config';
import { sarif } from '../src/sarif';
import { exitCode, scan, type Result } from '../src/scan';

interface Request {
  method: string;
  path: string;
  query: URLSearchParams;
  user: string;
  body: any;
  origin: string;
}
type Answer = { status?: number; body?: unknown; headers?: Record<string, string> };

const read = async (request: IncomingMessage) => {
  let text = '';
  for await (const chunk of request) text += chunk;
  return text ? JSON.parse(text) : undefined;
};

/** Runs a scan against a small API described by `paths` and answered by `answer`. */
async function scanApi(
  paths: Record<string, string[]>,
  answer: (request: Request) => Answer,
  extra: Partial<Config> = {},
  writes = false,
): Promise<Result[]> {
  let origin = '';
  const spec = {
    paths: Object.fromEntries(
      Object.entries(paths).map(([path, methods]) => [path, Object.fromEntries(methods.map((m) => [m, {}]))]),
    ),
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, origin);
    const reply =
      url.pathname === '/openapi.json'
        ? { body: spec }
        : answer({
            method: request.method!,
            path: url.pathname,
            query: url.searchParams,
            user: (request.headers.authorization ?? '').replace('Bearer ', ''),
            body: await read(request),
            origin,
          });
    response.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...reply.headers });
    response.end(JSON.stringify(reply.body ?? {}));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    return await scan(
      {
        baseUrl: origin,
        spec: `${origin}/openapi.json`,
        tenants: { a: { headers: { authorization: 'a' } }, b: { headers: { authorization: 'b' } } },
        ...extra,
      },
      { writes },
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

const summary = (results: Result[]) => results.map((r) => `${r.status} ${r.method} ${r.path}`).sort();
const docs = { '/docs': ['get'], '/docs/{id}': ['get'] };

test('a changing field does not hide a leak', async () => {
  let request = 0;
  const record = (id: string) => ({ id, secret: `data of ${id}`, viewedAt: ++request });
  const results = await scanApi(docs, ({ path }) => ({
    body: path === '/docs' ? [record('doc_a'), record('doc_b')] : record(path.split('/')[2]),
  }));
  assert.deepEqual(summary(results), ['LEAK GET /docs', 'LEAK GET /docs/{id}']);
  assert.equal(exitCode(results), 1);
});

test('equal ids with different content are never a silent pass', async () => {
  const answer = ({ user }: Request) => ({ body: [{ id: 1, owner: user }] });
  const unsure = await scanApi({ '/docs': ['get'] }, answer);
  assert.deepEqual(summary(unsure), ['UNSURE GET /docs']);
  const declared = await scanApi({ '/docs': ['get'] }, answer, { idsPerTenant: true });
  assert.deepEqual(summary(declared), ['OK GET /docs']);
});

/** Tenant B's second page holds one of tenant A's records. */
const secondPageLeak = (user: string, page: number) => {
  const pages = user === 'a' ? [['a1'], ['a2']] : [['b1'], ['a2']];
  return (pages[page - 1] ?? []).map((id) => ({ id }));
};

test('reads later pages from a Link header', async () => {
  const results = await scanApi({ '/docs': ['get'] }, ({ user, query }) => {
    const page = Number(query.get('page') ?? 1);
    const headers: Record<string, string> = page === 1 ? { link: '</docs?page=2>; rel="next"' } : {};
    return { body: secondPageLeak(user, page), headers };
  });
  assert.deepEqual(summary(results), ['LEAK GET /docs']);
});

test('reads later pages by number or cursor when configured', async () => {
  const numbered = await scanApi(
    { '/docs': ['get'] },
    ({ user, query }) => ({ body: secondPageLeak(user, Number(query.get('page') ?? 1)) }),
    { pagination: { param: 'page' } },
  );
  assert.deepEqual(summary(numbered), ['LEAK GET /docs']);

  const cursor = await scanApi(
    { '/docs': ['get'] },
    ({ user, query }) => {
      const page = query.has('after') ? 2 : 1;
      return { body: { data: secondPageLeak(user, page), meta: { nextCursor: page === 1 ? 'x' : null } } };
    },
    { pagination: { param: 'after', next: 'meta.nextCursor' } },
  );
  assert.deepEqual(summary(cursor), ['LEAK GET /docs']);
});

test('the last page of a numbered API is not reported as unread', async () => {
  const results = await scanApi({ '/docs': ['get'] }, ({ user, query }) => {
    const page = Number(query.get('page') ?? 1);
    const next = page === 1 ? '/docs?page=2' : null;
    return { body: { data: [{ id: `${user}${page}` }], links: { next }, meta: { totalPages: 2 } } };
  });
  assert.deepEqual(summary(results), ['OK GET /docs']);
});

test('unread pages are not a pass, and credentials are not sent to another host', async () => {
  let elsewhere = 0;
  const other = createServer((_, response) => {
    elsewhere++;
    response.end('[]');
  });
  await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
  const port = (other.address() as { port: number }).port;
  try {
    const results = await scanApi({ '/docs': ['get'] }, ({ user }) => ({
      body: { data: [{ id: `${user}1` }], next: `http://127.0.0.1:${port}/docs?page=2` },
    }));
    assert.deepEqual(summary(results), ['UNSURE GET /docs']);
    assert.equal(elsewhere, 0);
  } finally {
    other.close();
  }
});

/** Each tenant has one project. Tasks can be created and filtered by project, with no ownership check. */
function projectApi() {
  const tasks = [
    { id: 't_a', projectId: 'p_a', owner: 'a' },
    { id: 't_b', projectId: 'p_b', owner: 'b' },
  ];
  return ({ method, path, query, user, body }: Request): Answer => {
    if (path === '/projects') return { body: [{ id: `p_${user}` }] };
    if (path.startsWith('/projects/')) return { body: { id: path.split('/')[2] } };
    if (method === 'POST') {
      const task = { id: `t_${tasks.length}`, projectId: body.projectId, owner: user };
      tasks.push(task);
      return { status: 201, body: task };
    }
    const wanted = query.get('projectId');
    return { body: tasks.filter((t) => (wanted ? t.projectId === wanted : t.owner === user)) };
  };
}

test('finds leaks through ids in the query string and the request body', async () => {
  const results = await scanApi(
    { '/projects': ['get'], '/tasks': ['post'], '/search': ['get'] },
    projectApi(),
    {
      query: { 'GET /search': 'projectId={{/projects}}' },
      bodies: { 'POST /tasks': { projectId: '{{/projects}}' } },
    },
    true,
  );
  assert.deepEqual(summary(results), ['LEAK GET /search', 'LEAK POST /tasks', 'OK GET /projects']);
});

/** An admin and a viewer in tenant A. The viewer must not delete or see keys, but can. */
function rolesApi({ path, method, user, body }: Request): Answer {
  if (path === '/login') return { body: { data: { token: body.password } } };
  if (!['a', 'b', 'viewer'].includes(user)) return { status: 401 };
  if (path === '/docs') return { body: [{ id: user === 'b' ? 'd_b' : 'd_a' }] };
  if (path === '/keys') return { body: [{ id: user === 'b' ? 'k_b' : 'k_a', secret: 's' }] };
  if (path === '/audit') return user === 'viewer' ? { status: 403 } : { body: [{ id: `log_${user}` }] };
  if (method === 'DELETE') return user === 'b' ? { status: 404 } : { body: { deleted: true } };
  return { status: 404 };
}

test('logs in and checks what a role inside a tenant can reach', async () => {
  const login = (password: string) => ({ path: '/login', body: { password }, token: 'data.token' });
  const results = await scanApi(
    { '/docs': ['get'], '/keys': ['get'], '/audit': ['get'], '/docs/{id}': ['delete'] },
    rolesApi,
    {
      tenants: { a: { login: login('a') }, b: { login: login('b') } },
      roles: { viewer: { login: login('viewer'), denied: ['GET /keys', 'GET /audit', 'DELETE /docs/{id}'] } },
    },
    true,
  );
  const viewer = results.filter((r) => r.role === 'viewer');
  assert.deepEqual(summary(viewer), ['LEAK DELETE /docs/{id}', 'LEAK GET /keys', 'OK GET /audit']);
});

test('rejects a denied route that is not in the document', async () => {
  const roles = { viewer: { headers: { authorization: 'viewer' }, denied: ['GET /typo'] } };
  await assert.rejects(scanApi({ '/docs': ['get'] }, rolesApi, { roles }), /not in the OpenAPI document/);
});

test('writes leaks and unsure results to SARIF', () => {
  const log = sarif(
    [
      { status: 'LEAK', method: 'GET', path: '/a', detail: 'x' },
      { status: 'LEAK', method: 'GET', path: '/b', detail: 'x', role: 'viewer' },
      { status: 'UNSURE', method: 'GET', path: '/c', detail: 'x' },
      { status: 'OK', method: 'GET', path: '/d', detail: 'x' },
    ],
    'leakcheck.config.json',
  );
  assert.deepEqual(
    log.runs[0].results.map((r) => `${r.level} ${r.ruleId}`),
    ['error tenant-leak', 'error role-violation', 'warning isolation-unproven'],
  );
});
