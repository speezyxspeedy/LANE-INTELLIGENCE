import { mkdirSync, writeFileSync } from 'node:fs';
import { defaults, experiment, toCsv } from './run';
const seed = Number(process.argv[2] ?? defaults.seed);
const trials = Number(process.argv[3] ?? defaults.trials);
if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(trials) || trials < 1 || trials > 50) throw new Error('Provide an integer seed and 1–50 trials.');
mkdirSync('simulator/reports', { recursive: true });
for (const count of [10, 100, 1000]) {
  const report = experiment({ ...defaults, count, seed, trials });
  writeFileSync('simulator/reports/drivers-' + count + '.json', JSON.stringify({ ...report, results: report.results.map(({ trace, ...row }) => row),
    temporal: report.temporal.runs.map(trial => trial.map(({ events: _events, ...row }) => row)) }, null, 2));
  writeFileSync('simulator/reports/drivers-' + count + '.csv', toCsv(report.results));
  console.table(report.summary.map(row => ({ drivers: count, method: row.method, parked: row.stats.success.mean,
    failed: row.stats.failed.mean, overload: row.stats.overload.mean, milliseconds: row.stats.latencyMs.mean?.toFixed(2) })));
}
