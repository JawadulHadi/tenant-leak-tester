<!-- {% raw %} -->
# tenant-leak-tester guide

- [What it checks](#what-it-checks)
- [How it works](#how-it-works)
- [Install](#install)
- [Try it on the demo](#try-it-on-the-demo)
- [Set up your API](#set-up-your-api)
- [Configuration](#configuration)
- [Logging in](#logging-in)
- [Ids in query strings and request bodies](#ids-in-query-strings-and-request-bodies)
- [Roles inside a tenant](#roles-inside-a-tenant)
- [Pagination](#pagination)
- [Write tests](#write-tests)
- [Results](#results)
- [Run it in CI](#run-it-in-ci)
- [SARIF reports](#sarif-reports)
- [Troubleshooting](#troubleshooting)
- [What it does with your credentials](#what-it-does-with-your-credentials)
- [Limits](#limits)
- [Development](#development)

## What it checks

In a multi-tenant application, each customer (tenant) must only reach their own data. When an API looks a record up by its id and forgets to check who owns it, one customer can read or change another customer's records. OWASP calls this Broken Object Level Authorization (BOLA), the first entry in its API Security Top 10 (2023).

The tool sends real requests to a running API and reports the routes where tenant B reaches tenant A's data. It can also check that lower-privilege users inside tenant A cannot use routes they are denied.

It does not read your source code, so it works with any framework that can produce an OpenAPI 3 document in JSON.

Use it only on systems you own or have written permission to test.

## How it works

```mermaid
flowchart TD
  spec[OpenAPI document] --> login[Log in as tenant A and tenant B]
  login --> lists[List routes: do both tenants receive the same record?]
  lists --> records[Record routes: B requests A's ids]
  records --> roles[Roles: each role tries its denied routes]
  roles --> writes[With --writes: B creates, changes and deletes, then A reads back]
  writes --> report[Report and exit code]
```

1. **List routes** (`GET` without a path parameter) are called as A and as B. The same record for both is a leak.
2. **Record routes** (`GET /invoices/{id}`) get an id that A can list and B cannot. If B can list all of A's ids, one of them is used anyway.
3. **Write routes** are called as B against A's records. The tool then reads the data back as A to see whether it changed.

A response that only differs by a timestamp or a signed URL is still the same record. To find such fields, the tool asks for A's data twice and ignores whatever differs between the two answers.

When the tool cannot tell whether access was blocked, it reports `UNSURE`, not `OK`.

## Install

You need Node.js 22 or later. The tool has no runtime dependencies.

```sh
npx tenant-leak-tester --config tlt.config.json
```

To keep it in a project:

```sh
npm install --save-dev tenant-leak-tester
```

| Option | Purpose |
|---|---|
| `--config <file>` | Config file. Default: `tlt.config.json` |
| `--writes` | Also send `POST`, `PATCH`, `PUT` and `DELETE` |
| `--sarif <file>` | Also write the findings to a SARIF file |
| `--help` | Show the options |

## Try it on the demo

The repository includes a small NestJS API with deliberate bugs.

```sh
git clone https://github.com/JawadulHadi/tenant-leak-tester
cd tenant-leak-tester
npm install
npm run demo
```

Part of the output:

```text
✗ LEAK   GET    /reports/search              both tenants receive the same 2 record(s), e.g. inv_a1
✗ LEAK   GET    /invoices/{id}               B read A's data at /invoices/inv_a1 (200)
✗ LEAK   POST   /projects/{projectId}/tasks  B created a record that shows up for A at /projects/prj_a1/tasks
✗ LEAK   PATCH  /invoices/{id}               B's request on A's record was accepted (200)
✗ LEAK   DELETE /invoices/{id}               B changed or deleted A's data at /invoices/inv_a1
✓ OK     GET    /projects/{id}               B refused (404)
```

`npm run companies -- "First Ltd" "Second Ltd"` signs up two companies of your choosing in the demo, once with the bugs and once without.

## Set up your API

1. Use a **test** environment with disposable data.
2. Create two tenants. Give each one some records of every kind you want tested.
3. Find your OpenAPI JSON. For NestJS with `SwaggerModule.setup('api', ...)` it is at `/api-json`. FastAPI serves it at `/openapi.json`.
4. Write `tlt.config.json`.
5. Run without `--writes` first. Read the `SKIP` lines: they are routes that were not tested.

The request URL is `baseUrl` followed by the path exactly as the document writes it. The `servers` section of the document is not used.

## Configuration

A small config:

```json
{
  "baseUrl": "http://localhost:3000",
  "spec": "http://localhost:3000/api-json",
  "tenants": {
    "a": { "headers": { "authorization": "Bearer ${TENANT_A_TOKEN}" } },
    "b": { "headers": { "authorization": "Bearer ${TENANT_B_TOKEN}" } }
  },
  "ignore": ["GET /health"]
}
```

| Key | Required | Purpose |
|---|---|---|
| `baseUrl` | yes | Address of the API |
| `spec` | yes | OpenAPI 3 JSON: a URL, or a file path relative to the config file. YAML is not read |
| `tenants.a`, `tenants.b` | yes | `headers`, `login`, or both |
| `roles` | no | Users inside tenant A, each with a `denied` list |
| `ignore` | no | Routes that are public or shared on purpose, written as `"GET /health"` |
| `query` | no | Query string per route, e.g. `{ "GET /search": "q=invoice" }` |
| `bodies` | no | JSON request body per route, for write tests |
| `targets` | no | Tenant A's ids per path, for routes the tool cannot discover |
| `pagination` | no | How to ask for the next page of a list |
| `idsPerTenant` | no | `true` when each tenant numbers records from 1 |

`${NAME}` is replaced by the environment variable `NAME` inside `tenants` and `roles`. A missing variable stops the run.

### targets

Use `targets` when a record route has no list route to take ids from. The key is the path, and only the first entry is used. A route with several parameters takes one array of ids:

```json
"targets": {
  "/files/{id}": ["f_123"],
  "/projects/{projectId}/files/{fileId}": [["p_1", "f_9"]]
}
```

### idsPerTenant

If both tenants have an invoice number 1, equal ids do not mean a shared record. By default the tool reports `UNSURE` for that. With `"idsPerTenant": true` it compares the content only. Record routes are then skipped when B lists the same id, so give them `targets`.

## Logging in

Ready-made `headers` work for API keys and long-lived tokens. For short-lived tokens, let the tool log in:

```json
"tenants": {
  "a": {
    "login": {
      "path": "/auth/login",
      "body": { "email": "a@example.test", "password": "${TENANT_A_PASSWORD}" },
      "token": "data.accessToken"
    }
  },
  "b": {
    "login": {
      "path": "/auth/login",
      "body": { "email": "b@example.test", "password": "${TENANT_B_PASSWORD}" },
      "token": "data.accessToken"
    }
  }
}
```

| Key | Default | Purpose |
|---|---|---|
| `path` | required | Path under `baseUrl`, or a full URL for a separate login server |
| `body` | | Sent as JSON |
| `method` | `POST` | |
| `token` | | Where the token is in the response, with dots: `data.accessToken` |
| `header` | `authorization` | Header that carries the token |
| `prefix` | `Bearer ` | Text before the token. Use `""` for none |

Without `token`, the cookies set by the login response are used.

Form-encoded logins and two-factor steps are not supported. Get a token yourself and pass it in `headers`.

## Ids in query strings and request bodies

Some routes take an id outside the path. Write `{{/projects}}` where one of tenant A's ids belongs; the tool takes it from `GET /projects`.

```json
"query": { "GET /reports": "projectId={{/projects}}" },
"bodies": {
  "POST /tasks": { "projectId": "{{/projects}}", "title": "leak test" }
}
```

A body value that is only a placeholder keeps the id's type, so a numeric id is sent as a number.

## Roles inside a tenant

Each role is a user **of tenant A** with fewer rights than `tenants.a`.

```json
"roles": {
  "viewer": {
    "headers": { "authorization": "Bearer ${VIEWER_TOKEN}" },
    "denied": ["GET /api-keys", "DELETE /invoices/{id}"]
  }
}
```

- A denied `GET` is a leak when the role receives the data tenant A receives.
- A denied write is a leak when it is accepted or changes A's data. These run only with `--writes`.
- A route name that is not in the OpenAPI document stops the run, so a typo cannot pass silently.
- Each role must be able to read at least one list route that is not denied. This stops an expired token from looking like good permissions.

## Pagination

For list responses (an array, or an array under `data`, `items`, `results` or `records`), these are followed with no setup:

- a `Link` header with `rel="next"`
- a `next` or `links.next` address in the body

Next links that leave `baseUrl` are never followed.

For other styles, add `pagination`:

```json
"pagination": { "param": "page" }
```

```json
"pagination": { "param": "cursor", "next": "meta.nextCursor", "maxPages": 20 }
```

Without `next`, pages are numbered 2, 3, 4 and so on. `maxPages` defaults to 50.

If a response says there is more (`hasMore`, `nextCursor`, `totalPages` and similar) and the next page cannot be requested, a clean comparison is reported as `UNSURE`.

## Write tests

`--writes` sends real requests. If your API has a leak, **tenant A's records really are changed, deleted or added to**. `POST` routes may also send email or start other actions. Use disposable data in a test environment.

| Method | Tested when | A leak is |
|---|---|---|
| `POST` | the route has a path parameter or a `bodies` entry | a new record appears for A, A's data changes, or B's request is accepted and returns A's id |
| `PATCH`, `PUT` | the route has a path parameter or a `{{/...}}` placeholder | A's data changes, or the request on A's record is accepted |
| `DELETE` | the same | A's record is gone or changed, or the request is accepted |

`PATCH`, `PUT` and `POST` send the `bodies` entry, or `{}` when there is none. If your API rejects the body before checking ownership, you get `UNSURE`: add a valid body.

Read checks run first, then `POST`, `PATCH`, `PUT` and `DELETE`.

## Results

| Result | Meaning |
|---|---|
| `LEAK` | B or a role received, created, changed or deleted data it should not reach |
| `UNSURE` | The tool could not tell. Check the route by hand |
| `OK` | B or the role was refused (403 or 404), or got none of A's data |
| `SKIP` | Not tested. The line says why |

| Exit code | Meaning |
|---|---|
| `0` | No leak, nothing unsure, and at least one check passed |
| `1` | At least one leak |
| `2` | Isolation not proven: something was unsure, nothing was tested, or the run failed |

Skipped routes do not change the exit code. Read them.

## Run it in CI

Your job must start the API with two seeded tenants before the check.

### GitHub Actions

```yaml
jobs:
  tenant-isolation:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - name: Start the API with test data
        run: ./scripts/start-test-api.sh   # your own script
      - uses: JawadulHadi/tenant-leak-tester@v1
        with:
          config: tlt.config.json
          writes: 'true'                   # leave out to test reads only
          sarif: tenant-leaks.sarif
        env:
          TENANT_A_TOKEN: ${{ secrets.TENANT_A_TOKEN }}
          TENANT_B_TOKEN: ${{ secrets.TENANT_B_TOKEN }}
```

| Input | Default | Purpose |
|---|---|---|
| `config` | `tlt.config.json` | Config file in your repository |
| `writes` | `false` | Also send the write requests |
| `sarif` | | Write the findings to this file |

### Other CI systems

```sh
npx tenant-leak-tester --config tlt.config.json --sarif tenant-leaks.sarif
```

The exit code fails the job on a leak or an unproven route.

## SARIF reports

`--sarif` writes `LEAK` as an error and `UNSURE` as a warning. The rules are `tenant-leak`, `role-violation` and `isolation-unproven`. A running API has no source line, so every finding points at the config file; the route is in the message.

To show the findings in GitHub code scanning:

```yaml
permissions:
  security-events: write
steps:
  # ... the tenant-leak-tester step ...
  - uses: github/codeql-action/upload-sarif@v3
    if: always()
    with:
      sarif_file: tenant-leaks.sarif
```

Code scanning on private repositories needs a paid GitHub plan.

## Troubleshooting

| Message | What to do |
|---|---|
| `Tenant a cannot read any list route` | Check `baseUrl`, the token and that the API is running |
| `Tenants a and b use the same credentials` | Give each tenant its own user |
| `Login for tenant a failed with 401` | Check the login `path` and `body` |
| `no token at "..." in the response` | Fix `token` to match the response |
| `No "paths" in OpenAPI document` | Point `spec` at the JSON document, not the Swagger page |
| `"..." is not in the OpenAPI document` | Write the denied route exactly as the document does |
| `no record that only A can list` | Seed data for tenant A, or set `targets` |
| `both tenants receive the same response; it has no record ids` | If the route is public or shared, add it to `ignore` |
| `both tenants get id ... with different content` | Check by hand. If ids repeat per tenant, set `idsPerTenant` |
| `not every page was read` | Set `pagination` |
| `got 400; a valid entry in "bodies" may be needed` | Add a body your API accepts |
| `accepted (...) but A's data looks unchanged` | Check what the request did; some actions leave nothing to read back |

Records that are identical for both tenants, such as shared plans or country lists, are reported as leaks. Add those routes to `ignore`.

## What it does with your credentials

- Tokens and passwords are read from the config or environment variables and sent to `baseUrl`, and to the login URL you configure.
- Redirects are not followed, and next-page links outside `baseUrl` are ignored.
- The OpenAPI document is fetched without credentials.
- Nothing is sent anywhere else.
- Reports name routes and record ids, not record contents.

Keep passwords and tokens out of the config file. Use `${NAME}`.

Requests time out after 15 seconds.

## Limits

A clean run is not proof that your API is safe, and it does not replace a security review.

- Ids in request headers are not tested.
- A list split into pages with no sign of it in the response is read only once, unless `pagination` is set.
- Records need an `id`, `_id` or `uuid` field.
- With `idsPerTenant`, a field that differs per viewer can hide a leaked record.
- A change that does not show when tenant A reads the data back is reported as `UNSURE` or missed.
- GraphQL, gRPC and WebSocket APIs are not covered.

## Development

```sh
npm install
npm test
```

| File | Contents |
|---|---|
| `src/scan.ts` | The checks |
| `src/records.ts` | Comparing records |
| `src/pages.ts` | Reading lists page by page |
| `src/http.ts` | Requests and logging in |
| `src/config.ts` | Config types and loading |
| `src/report.ts`, `src/sarif.ts` | Output |
| `src/cli.ts` | Command line |
| `demo/` | The demo API |
| `test/` | Tests against the demo and small local servers |

### Releasing a new version

1. Add the notes to `CHANGELOG.md` under a heading such as `## [0.2.0] - 2027-01-15`.
2. Set the same version with `npm version 0.2.0 --no-git-tag-version`, then commit and push.
3. Push the tag: `git tag v0.2.0` and `git push origin v0.2.0`.

The tag starts `.github/workflows/publish.yml`, which tests, publishes to npm and creates the GitHub release with those notes.

Report problems at https://github.com/JawadulHadi/tenant-leak-tester/issues.
<!-- {% endraw %} -->
