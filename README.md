# tenant-leak-tester

Checks one thing: can one customer of your API see or change another customer's data?

It reads your OpenAPI document, logs in as two test tenants, takes record ids that belong to tenant A and requests them as tenant B.

## Try it on the demo

Needs Node.js 22 or later.

```sh
npm install
npm run demo
```

The demo starts a small NestJS API with deliberate bugs and reports them.

## Use it on your API

1. Create two tenants in a **test** environment, each with some data of its own.
2. Copy `tlt.config.example.json` to `tlt.config.json` and edit it.
3. Set the tokens as environment variables and run:

```sh
npm run build
node dist/src/cli.js --config tlt.config.json
```

For NestJS with `SwaggerModule.setup('api', ...)`, the document is at `/api-json`.

| Config key | Purpose |
|---|---|
| `baseUrl`, `spec` | The API, and its OpenAPI 3 JSON (URL or file) |
| `tenants.a`, `tenants.b` | Request headers for each tenant; `${NAME}` reads an environment variable |
| `ignore` | Routes that are public or shared on purpose |
| `query` | Query strings for routes that need them |
| `targets` | Tenant A's ids, for routes the tool cannot discover, e.g. `{ "/files/{id}": ["f_123"] }` |
| `bodies` | Valid request bodies for write tests |

## Results

| Result | Meaning |
|---|---|
| `LEAK` | B received, changed or deleted A's data |
| `UNSURE` | The tool could not tell; check by hand |
| `OK` | B was refused or got none of A's data |
| `SKIP` | Not tested; the reason is shown |

Exit code: `0` no leak found and nothing unsure, `1` leak, `2` isolation not proven (including when nothing was tested).

## Write tests

`--writes` sends `PATCH`, `PUT` and `DELETE`. If your API has a leak, **tenant A's records really are changed or deleted**. Use disposable data.

## GitHub Actions

Start your API with seeded test data in an earlier step, then:

```yaml
- uses: OWNER/tenant-leak-tester@v1   # replace OWNER once the repository is published
  with:
    config: tlt.config.json
  env:
    TENANT_A_TOKEN: ${{ secrets.TENANT_A_TOKEN }}
    TENANT_B_TOKEN: ${{ secrets.TENANT_B_TOKEN }}
```

## Limits

A clean run is not proof that your API is safe.

- Only `GET`, `PATCH`, `PUT` and `DELETE` are tested. `POST` is not, including creating records under another tenant's parent.
- Only path parameters are attacked, not ids sent in query strings, headers or bodies.
- Only the first page of each list is compared.
- Records need an `id`, `_id` or `uuid` field.
- Lists with identical records for both tenants are reported as leaks. Put shared reference data in `ignore`.
- It compares two tenants, not roles inside one tenant.
