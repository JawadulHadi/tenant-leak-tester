import type { Result, Status } from './scan';

const MARK: Record<Status, string> = { LEAK: '✗ LEAK  ', OK: '✓ OK    ', UNSURE: '! UNSURE', SKIP: '? SKIP  ' };
const ORDER: Status[] = ['LEAK', 'UNSURE', 'OK', 'SKIP'];

export function format(results: Result[]): string {
  const width = Math.max(0, ...results.map((r) => r.path.length));
  const lines = [...results]
    .sort((x, y) => ORDER.indexOf(x.status) - ORDER.indexOf(y.status))
    .map((r) => {
      const role = r.role ? `[role ${r.role}] ` : '';
      return `${MARK[r.status]} ${r.method.padEnd(6)} ${r.path.padEnd(width)}  ${role}${r.detail}`;
    });
  const totals = ORDER.map((s) => `${results.filter((r) => r.status === s).length} ${s}`).join(', ');
  return [...lines, '', totals].join('\n');
}
