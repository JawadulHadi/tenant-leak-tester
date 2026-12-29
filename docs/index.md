# Can one customer of your API reach another customer's data?

`tenant-leak-tester` answers that one question. It reads your OpenAPI document, logs in as two test tenants and uses tenant A's record ids as tenant B.

```sh
npx tenant-leak-tester --config tlt.config.json
```

[Read the guide](guide.md) ·
[Release notes](https://github.com/JawadulHadi/tenant-leak-tester/blob/main/CHANGELOG.md) ·
[Source on GitHub](https://github.com/JawadulHadi/tenant-leak-tester) ·
[Package on npm](https://www.npmjs.com/package/tenant-leak-tester)

## What a run looks like

```text
✗ LEAK   GET    /reports/search   both tenants receive the same 2 record(s), e.g. inv_a1
✗ LEAK   GET    /invoices/{id}    B read A's data at /invoices/inv_a1 (200)
✗ LEAK   DELETE /invoices/{id}    B changed or deleted A's data at /invoices/inv_a1
✓ OK     GET    /projects/{id}    B refused (404)
```

This output comes from the demo API in the repository, which has deliberate bugs.

## What it does

- Finds records that two tenants can both list, read, change or delete
- Tests ids in paths, query strings and request bodies
- Checks what lower-privilege users inside a tenant can reach
- Logs in for you, and reads lists page by page
- Reports `UNSURE`, not `OK`, when it cannot tell
- Fails your CI job, with a GitHub Action and SARIF reports

It works with any framework that produces an OpenAPI 3 document in JSON.

Use it only on systems you own or have written permission to test. A clean run is not proof that your API is safe.
