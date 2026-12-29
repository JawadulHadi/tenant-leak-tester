import type { Config } from '../src/config';
import { ok, send } from '../src/http';
import { format } from '../src/report';
import { exitCode, scan } from '../src/scan';
import { startDemo } from './app';
import { demoConfig } from './config';

/** Signs up a company through the API, gives it data, and returns its login headers. */
async function createCompany(url: string, name: string) {
  const post = async (path: string, headers: Record<string, string>, body: unknown) => {
    const reply = await send(url, 'POST', path, { headers }, body);
    if (!ok(reply)) throw new Error(`POST ${path} failed with ${reply.status}`);
    return reply.body as { id: string; token: string };
  };
  const { token } = await post('/companies', {}, { name });
  const headers = { authorization: `Bearer ${token}` };
  const invoice = await post('/invoices', headers, { title: `${name} invoice` });
  const project = await post('/projects', headers, { title: `${name} project` });
  const task = await post(`/projects/${project.id}/tasks`, headers, { title: `${name} task` });
  console.log(`Created ${name}: ${invoice.id}, ${project.id}, ${task.id}`);
  return { headers };
}

async function main() {
  const [nameA = 'Alpha Traders', nameB = 'Beta Logistics'] = process.argv.slice(2);
  for (const leaky of [true, false]) {
    console.log(`\n=== API ${leaky ? 'WITH bugs' : 'with the bugs FIXED'} ===`);
    const { app, url } = await startDemo(leaky);
    try {
      const config: Config = {
        ...demoConfig(url),
        tenants: { a: await createCompany(url, nameA), b: await createCompany(url, nameB) },
      };
      const results = await scan(config, { writes: true });
      console.log(`\n${format(results)}\nExit code: ${exitCode(results)}`);
    } finally {
      await app.close();
    }
  }
}

main().catch((error: Error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
