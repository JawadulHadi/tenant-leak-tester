import type { Result } from './scan';

const RULES = {
  'tenant-leak': "One tenant can reach another tenant's data",
  'role-violation': 'A role can use a route it is denied',
  'isolation-unproven': 'The tool could not tell whether access was blocked',
};

/** SARIF 2.1.0, the format GitHub code scanning and most CI dashboards read. */
export function sarif(results: Result[], configFile: string) {
  const findings = results.filter((r) => r.status === 'LEAK' || r.status === 'UNSURE');
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'tenant-leak-tester',
            informationUri: 'https://github.com/JawadulHadi/tenant-leak-tester',
            rules: Object.entries(RULES).map(([id, text]) => ({ id, shortDescription: { text } })),
          },
        },
        results: findings.map((r) => {
          const ruleId =
            r.status === 'UNSURE' ? 'isolation-unproven' : r.role ? 'role-violation' : 'tenant-leak';
          const route = `${r.method} ${r.path}`;
          return {
            ruleId,
            level: r.status === 'LEAK' ? 'error' : 'warning',
            message: { text: `${route}: ${r.detail}` },
            locations: [
              {
                // A running API has no source line, so findings point at the config file.
                physicalLocation: { artifactLocation: { uri: configFile }, region: { startLine: 1 } },
                logicalLocations: [{ fullyQualifiedName: route }],
              },
            ],
            partialFingerprints: { 'route/v1': [ruleId, route, r.role ?? ''].join(':') },
          };
        }),
      },
    ],
  };
}
