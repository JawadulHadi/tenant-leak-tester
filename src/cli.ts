#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { loadConfig } from './config';
import { format } from './report';
import { exitCode, scan } from './scan';

async function main() {
  const { values } = parseArgs({
    options: {
      config: { type: 'string', default: 'tlt.config.json' },
      writes: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log('Usage: tenant-leak-tester [--config tlt.config.json] [--writes]');
    console.log('--writes also sends PATCH, PUT and DELETE. Use it on disposable test data only.');
    return;
  }
  const results = await scan(loadConfig(values.config), { writes: values.writes });
  console.log(format(results));
  process.exitCode = exitCode(results);
}

main().catch((error: Error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 2;
});
