import { writeFileSync } from 'node:fs';
import { defaultWeights } from '@lane/core';
import { defaults, runTrial } from './run';

const profiles = [
  { name: 'balanced', values: defaultWeights },
  { name: 'less-walking', values: { ...defaultWeights, walk: 2.4 } },
  { name: 'availability-first', values: { ...defaultWeights, risk: 16 } },
  { name: 'road-stress-first', values: { ...defaultWeights, stress: 12 } },
  { name: 'evidence-first', values: { ...defaultWeights, uncertainty: 12 } },
];
const seeds = [101, 102, 103, 104, 105];
const rows = profiles.map(profile => {
  const trials = seeds.map((seed, index) => runTrial({
    ...defaults, count: 100, external: [.15, .3, .55, .4, .26][index], weights: profile.values,
  }, seed, 'lane'));
  const mean = (metric: 'success' | 'meanWalkingMeters' | 'extraDrivingMeters' | 'overload') =>
    trials.reduce((sum, trial) => sum + trial[metric], 0) / trials.length;
  return { name: profile.name, weights: profile.values, parked: mean('success'), walkMeters: mean('meanWalkingMeters'),
    extraDrivingMeters: mean('extraDrivingMeters'), overload: mean('overload') };
});
console.table(rows.map(({ weights: _weights, ...row }) => row));
writeFileSync('simulator/reports/weight-sensitivity.json', JSON.stringify({ seeds, rows }, null, 2));
