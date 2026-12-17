import { expect, it } from 'vitest';
import { defaults, experiment, methods, toCsv } from '@lane/simulator';

it('compares strategies on reproducible inputs and reconciles all attempts', () => {
  const config = { ...defaults, count: 10, trials: 2 };
  const first = experiment(config);
  const second = experiment(config);
  expect(first.results).toHaveLength(2 * methods.length);
  expect(first.results.map(({ latencyMs, ...row }) => row)).toEqual(second.results.map(({ latencyMs, ...row }) => row));
  expect(first.results.every(row => row.success + row.failed === config.count)).toBe(true);
  expect(first.batch[1].assigned).toBeGreaterThanOrEqual(first.batch[0].assigned);
  expect(toCsv(first.results).split('\n')).toHaveLength(first.results.length + 1);
});
