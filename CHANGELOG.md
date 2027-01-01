# Release notes

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2027-01-02

### Changed

- Renamed to LeakCheck. The npm package is `@jawadulhadi/leakcheck`, the command is `leakcheck`, and the GitHub Action is `JawadulHadi/leakcheck`.
- The default config file is `leakcheck.config.json`. An existing `tlt.config.json` is still used when `--config` is not given.
- GitHub does not redirect renamed Actions: update `uses:` lines that point at the old repository.

## [0.1.2] - 2026-12-29

The tool works exactly as in 0.1.1.

### Changed

- Releases are now published by a GitHub Actions workflow using npm trusted publishing, so no npm token is stored and npm records where each package was built.

## [0.1.1] - 2026-12-29

A documentation release. The tool works exactly as in 0.1.0.

### Added

- A [full guide](https://jawadulhadi.github.io/leakcheck/guide.html): every option, CI setup and troubleshooting.
- A [project website](https://jawadulhadi.github.io/leakcheck/).
- These release notes, now included in the npm package.

### Changed

- The README shows how to run the tool with `npx`.
- The package home page is now the project website.

## [0.1.0] - 2026-12-29

First release.

### Added

- Checks whether tenant B can reach tenant A's data, from an OpenAPI 3 JSON document: lists, single records, and ids in query strings and request bodies.
- Write tests with `--writes`: `POST`, `PATCH`, `PUT` and `DELETE`, checked by reading the data back as tenant A.
- Checks of the routes that roles inside a tenant are denied.
- Login with a token or cookie, or with ready-made headers.
- Lists read page by page.
- Results `LEAK`, `UNSURE`, `OK` and `SKIP`, with exit codes for CI.
- SARIF reports with `--sarif`, and a GitHub Action.

### Before you use it

- Needs Node.js 22 or later.
- `--writes` really changes, deletes and adds data. Use a test environment with disposable data.
- A clean run is not proof that your API is safe. See the [limits](https://jawadulhadi.github.io/leakcheck/guide.html#limits).

[0.1.2]: https://github.com/JawadulHadi/leakcheck/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/JawadulHadi/leakcheck/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/JawadulHadi/leakcheck/releases/tag/v0.1.0
