# tenant-leak-tester plugin

Can one customer of your API see or change another customer's data? This plugin helps Claude set up [tenant-leak-tester](https://github.com/JawadulHadi/tenant-leak-tester) for your API, explain what it finds and fix the causes.

The plugin holds instructions only. It runs no code and sends no requests. You run the test yourself.

Use it only on systems you own or have written permission to test.

## Skills

| Skill | Does |
| --- | --- |
| `setup-check` | Reads your project and writes `tlt.config.json` |
| `read-results` | Explains the report, finds the missing ownership check and proposes a fix |

## Try these

- "Check whether one tenant of this API can read another tenant's data."
- "Write a tlt.config.json for this project, including the viewer role."
- "Here is the leak report. Find the cause of each leak and propose a fix."

## Data

The skills have Claude read your project's source and the report you share. The tool itself, which you install and run yourself, sends requests only to the addresses in your config. See [PRIVACY.md](PRIVACY.md).

## Support

Open an issue at <https://github.com/JawadulHadi/tenant-leak-tester/issues>. MIT licensed.
