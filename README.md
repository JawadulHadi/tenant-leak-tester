# tenant-leak-tester

Checks one thing: can one customer of your API see or change another customer's data?

It reads your OpenAPI document, logs in as two test tenants, takes record ids that belong to tenant A and uses them as tenant B. It can also check what lower-privilege users inside tenant A can reach.

```sh
npx tenant-leak-tester --config tlt.config.json
```

Use it only on systems you own or have written permission to test.

**[Read the full guide](https://jawadulhadi.github.io/tenant-leak-tester/guide.html)** for every option, CI setup and troubleshooting.

## Try it on the demo

Needs Node.js 22 or later.

```sh
git clone https://github.com/JawadulHadi/tenant-leak-tester
cd tenant-leak-tester
npm install
npm run demo
```

The demo starts a small NestJS API with deliberate bugs and reports them.

## Use it on your API

1. Create two tenants in a **test** environment, each with some data of its own.
2. Write `tlt.config.json`, starting from [`tlt.config.example.json`](https://github.com/JawadulHadi/tenant-leak-tester/blob/main/tlt.config.example.json).
3. Set the secrets as environment variables and run:

```sh
npx tenant-leak-tester --config tlt.config.json
```

For NestJS with `SwaggerModule.setup('api', ...)`, the document is at `/api-json`.

| Option | Purpose |
|---|---|
| `--config` | Config file. Default `tlt.config.json` |
| `--writes` | Also send `POST`, `PATCH`, `PUT` and `DELETE` |
| `--sarif` | Also write the findings to a SARIF file |

| Config key | Purpose |
|---|---|
| `baseUrl`, `spec` | The API, and its OpenAPI 3 JSON (URL or file) |
| `tenants.a`, `tenants.b` | `headers` or `login` for each tenant; `${NAME}` reads an environment variable |
| `roles` | Users inside tenant A, and the routes each one must not use |
| `ignore` | Routes that are public or shared on purpose |
| `query` | Query strings for routes that need them |
| `bodies` | Request bodies for write tests |
| `targets` | Tenant A's ids, for routes the tool cannot discover, e.g. `{ "/files/{id}": ["f_123"] }` |
| `pagination` | How to ask for the next page of a list |
| `idsPerTenant` | `true` when each tenant numbers records from 1 |

### Logging in

Give ready-made `headers`, or let the tool log in:

```json
"a": {
  "login": {
    "path": "/auth/login",
    "body": { "email": "a@example.test", "password": "${TENANT_A_PASSWORD}" },
    "token": "data.accessToken"
  }
}
```

`token` is where the token is in the response. It is sent as `Authorization: Bearer <token>`; change that with `header` and `prefix`. Without `token`, the login cookies are used. The body is sent as JSON.

### Ids in query strings and request bodies

`{{/projects}}` becomes one of tenant A's ids from `GET /projects`:

```json
"query": { "GET /reports": "projectId={{/projects}}" },
"bodies": { "POST /tasks": { "projectId": "{{/projects}}", "title": "test" } }
```

### Roles inside a tenant

```json
"roles": {
  "viewer": {
    "headers": { "authorization": "Bearer ${VIEWER_TOKEN}" },
    "denied": ["GET /api-keys", "DELETE /invoices/{id}"]
  }
}
```

The role must be a user of tenant A. Denied write routes are tested only with `--writes`.

### Pagination

`Link` headers and `next` links are followed automatically, as long as they stay under `baseUrl`. For other styles:

```json
"pagination": { "param": "page" }
"pagination": { "param": "cursor", "next": "meta.nextCursor" }
```

## Results

| Result | Meaning |
|---|---|
| `LEAK` | B or a role received, created, changed or deleted data it should not reach |
| `UNSURE` | The tool could not tell; check by hand |
| `OK` | B or the role was refused or got none of A's data |
| `SKIP` | Not tested; the reason is shown |

Exit code: `0` no leak found and nothing unsure, `1` leak, `2` isolation not proven (including when nothing was tested). Skipped routes do not change the exit code, so read them.

## Write tests

`--writes` sends real requests. If your API has a leak, **tenant A's records really are changed, deleted or added to**, and `POST` routes may send email or take other actions. Use disposable data in a test environment.

A `POST` route is tested when it has a path parameter or an entry in `bodies`.

## GitHub Actions

Start your API with seeded test data in an earlier step, then:

```yaml
- uses: JawadulHadi/tenant-leak-tester@v1
  with:
    config: tlt.config.json
    sarif: tenant-leaks.sarif
  env:
    TENANT_A_TOKEN: ${{ secrets.TENANT_A_TOKEN }}
    TENANT_B_TOKEN: ${{ secrets.TENANT_B_TOKEN }}
```

To show the findings in GitHub code scanning, add a step after it:

```yaml
- uses: github/codeql-action/upload-sarif@v3
  if: always()
  with:
    sarif_file: tenant-leaks.sarif
```

## Limits

A clean run is not proof that your API is safe.

- Ids in request headers are not tested.
- A list that is split into pages with no sign of it in the response is read only once, unless `pagination` is set.
- Records need an `id`, `_id` or `uuid` field.
- Records that are identical for both tenants are reported as leaks. Put shared reference data in `ignore`.
- With `idsPerTenant`, a field that differs per viewer can hide a leaked record.
- A change that does not show when tenant A reads the data back is reported as `UNSURE` or missed.
- Routes behind GraphQL, gRPC or WebSockets are not covered.

## Release notes

See [what changed in each version](https://github.com/JawadulHadi/tenant-leak-tester/blob/main/CHANGELOG.md).

## License

MIT
