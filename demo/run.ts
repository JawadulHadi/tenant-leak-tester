import { format } from '../src/report';
import { exitCode, scan } from '../src/scan';
import { startDemo } from './app';
import { demoConfig } from './config';

async function main() {
  const { app, url } = await startDemo(true);
  try {
    const results = await scan(demoConfig(url), { writes: true });
    console.log(format(results));
    console.log(`\nA real run would exit with code ${exitCode(results)}.`);
  } finally {
    await app.close();
  }
}

void main();
