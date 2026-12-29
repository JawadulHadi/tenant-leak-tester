#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from './config';
import { format } from './report';
import { sarif } from './sarif';
import { exitCode, scan } from './scan';

async function main() {
  const { values } = parseArgs({
    options: {
      config: { type: 'string', default: 'tlt.config.json' },
      sarif: { type: 'string' },
      writes: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log('Usage: tenant-leak-tester [--config tlt.config.json] [--writes] [--sarif report.sarif]');
    console.log('--writes also sends POST, PATCH, PUT and DELETE. Use it on disposable test data only.');
    return;
  }
  const results = await scan(loadConfig(values.config), { writes: values.writes });
  console.log(format(results));
  if (values.sarif) {
    const configFile = relative(process.cwd(), resolve(values.config)).replaceAll('\\', '/');
    writeFileSync(values.sarif, JSON.stringify(sarif(results, configFile), null, 2));
  }
  process.exitCode = exitCode(results);
}

main().catch((error: Error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 2;
});
