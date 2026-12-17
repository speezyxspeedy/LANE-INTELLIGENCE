import { useEffect, useRef, useState } from 'react';
import { BarChart3, Download, FlaskConical, Play, RefreshCw } from 'lucide-react';
import { defaults, experiment, metrics, toCsv, type DurationProfile, type ScenarioPreset } from '@lane/simulator';
import { IntelligenceNetwork } from './intelligence-network';

const methodNames: Record<string, string> = {
  nearest: 'Nearest available',
  fastest: 'Shortest drive',
  fcfs: 'First come, first served',
  'lane-1': 'LANE 1.0',
  'no-balancing': 'Without balancing',
  'no-prediction': 'Without prediction',
  'no-confidence': 'Without confidence',
  'no-stress': 'Without stress penalty',
  lane: 'Complete LANE',
};

const metricNames = ['Parked', 'Failed', 'Mean min', 'Median min', 'P95 min', 'Extra drive m', 'Walk m', 'Utilization', 'MAE spaces', 'Core ms', 'Over-allocation', 'Stress violations'];
const download = (name: string, content: string, type: string) => {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const format = (value: number | null) => value === null ? '—' : value.toFixed(2);

export function Laboratory() {
  const [config, setConfig] = useState(defaults);
  const [result, setResult] = useState<ReturnType<typeof experiment>>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const worker = useRef<Worker | null>(null);
  const trace = result?.results.find(trial => trial.method === 'lane')?.trace ?? [];
  const allocated = trace.slice(0, step);

  useEffect(() => () => worker.current?.terminate(), []);
  useEffect(() => {
    if (!playing || step >= trace.length) return;
    const timer = window.setTimeout(() => { setStep(Math.min(trace.length, step + Math.max(1, Math.ceil(trace.length / 90)))); }, 45);
    return () => clearTimeout(timer);
  }, [step, playing, trace.length]);

  function run() {
    worker.current?.terminate();
    const current = new Worker(new URL('./lab.worker.ts', import.meta.url), { type: 'module' });
    worker.current = current;
    setWorking(true); setError('');
    current.onmessage = event => {
      setWorking(false);
      if (event.data.error) { setError(event.data.error); return; }
      setResult(event.data.result); setStep(0); setPlaying(true);
    };
    current.onerror = () => { setWorking(false); setError('The simulation worker stopped. Run the experiment again.'); };
    current.postMessage(config);
  }

  return (
    <main className="content-page lab-page">
      <div className="page-hero">
        <span className="eyebrow"><FlaskConical size={17}/> ISOLATED SIMULATION ENVIRONMENT</span>
        <h1>LANE Intelligence Center</h1>
        <p>Replay seeded parking demand, compare LANE 1.0 vs LANE 3.0 and baselines under identical scenario conditions.</p>
      </div>

      <div className="lab-grid">
        <form className="panel experiment-form" onSubmit={event => { event.preventDefault(); run(); }}>
          <h2>Experiment setup</h2>
          <label>Scenario
            <select aria-label="Scenario" value={config.scenarioPreset ?? 'nagpur-peak'} onChange={event => setConfig({ ...config, scenarioPreset: event.target.value as ScenarioPreset })}>
              <option value="nagpur-peak">Nagpur Core Peak</option>
              <option value="festival-surge">Festival Surge (High Traffic &amp; Demand)</option>
              <option value="curb-closure">Curb Closure Stress Test</option>
              <option value="balanced-morning">Balanced Morning</option>
            </select>
          </label>
          <div className="form-grid">
            <label>Vehicles
              <select aria-label="Vehicles" value={config.count} onChange={event => setConfig({ ...config, count: Number(event.target.value) })}>
                <option value={10}>10 vehicles</option>
                <option value={100}>100 vehicles</option>
                <option value={1000}>1,000 vehicles</option>
              </select>
            </label>
            <label>Parking duration
              <select aria-label="Duration distribution" value={config.durationProfile ?? 'mixed'} onChange={event => setConfig({ ...config, durationProfile: event.target.value as DurationProfile })}>
                <option value="short">Short (15–45m)</option>
                <option value="mixed">Mixed (15–120m)</option>
                <option value="long">Long (60–240m)</option>
              </select>
            </label>
          </div>
          <div className="form-grid">
            <label>Random seed<input type="number" required value={config.seed} onChange={event => setConfig({ ...config, seed: Number(event.target.value) })}/></label>
            <label>Trials<input type="number" required min={1} max={20} value={config.trials} onChange={event => setConfig({ ...config, trials: Number(event.target.value) })}/></label>
          </div>
          {([
            ['zoneCount', 'Parking zones', 2, 5, 1],
            ['capacityScale', 'Capacity multiplier', 0.3, 3, 0.1],
            ['traffic', 'Traffic intensity', 0, 1, 0.05],
            ['external', 'Unknown external arrivals', 0, 1, 0.05],
            ['departures', 'Departure rate', 0, 1, 0.05],
            ['overstayProbability', 'Overstay probability', 0, 0.4, 0.02],
            ['stressLimit', 'Incoming limit multiplier', 0.2, 2, 0.1],
            ['staleness', 'Survey age step (min)', 0, 360, 15],
          ] as const).map(([key, label, min, max, stepSize]) => (
            <label key={key}>
              {label}
              <span className="range-value">{config[key] ?? 0}</span>
              <input aria-label={label} type="range" min={min} max={max} step={stepSize} value={config[key] ?? 0}
                onChange={event => setConfig({ ...config, [key]: Number(event.target.value) })}/>
            </label>
          ))}
          <button className="primary full" disabled={working}><Play size={17}/>{working ? 'Running trials…' : 'Run experiment'}</button>
          {error && <p className="alert error" role="alert">{error}</p>}
        </form>

        <section className="panel playback">
          <h2><BarChart3 size={20}/> Vehicle allocation</h2>
          {!result ? <p className="empty-state">Run an experiment to replay the first LANE trial.</p> : <>
            <div className="playback-stat"><strong>{allocated.filter(event => event.outcome === 'parked').length}</strong> parked of {step} processed</div>
            {Object.keys(result.results.find(trial => trial.method === 'lane')!.allocations).map((zone, index) => {
              const parked = allocated.filter(event => event.zone === zone && event.outcome === 'parked').length;
              const full = allocated.filter(event => event.zone === zone && event.outcome === 'full').length;
              return (
                <div className="bar-row" key={zone}>
                  <span>Zone {index + 1}</span>
                  <div className="bar-track"><i style={{ width: Math.min(100, 100 * parked / Math.max(1, result.config.count / 3)) + '%' }}/></div>
                  <small>{parked} parked · {full} full</small>
                </div>
              );
            })}
            <label>Replay progress
              <input type="range" min={0} max={trace.length} value={step} onChange={event => { setPlaying(false); setStep(Number(event.target.value)); }}/>
            </label>
            <button className="secondary" onClick={() => { if (step === trace.length) setStep(0); setPlaying(step === trace.length || !playing); }}>
              <RefreshCw size={16}/>{playing && step < trace.length ? 'Pause replay' : 'Play replay'}
            </button>
          </>}
        </section>
      </div>

      {result && <>
        <IntelligenceNetwork experiment={result.temporal}/>
        <section className="panel benchmark">
          <div className="section-title">
            <div>
              <h2>Algorithm comparison</h2>
              <p>Mean ± standard deviation across {result.config.trials} trials · seed {result.config.seed}</p>
            </div>
            <div className="action-row">
              <button className="secondary" onClick={() => download('lane-benchmark.csv', toCsv(result.results), 'text/csv')}><Download size={15}/> CSV</button>
              <button className="secondary" onClick={() => download('lane-benchmark.json', JSON.stringify(result, null, 2), 'application/json')}><Download size={15}/> JSON</button>
            </div>
          </div>
          <div className="table-wrap"><table><thead><tr><th>Strategy</th>{metricNames.map(name => <th key={name}>{name}</th>)}</tr></thead><tbody>
            {result.summary.map(row => (
              <tr key={row.method}>
                <th>{methodNames[row.method] ?? row.method}</th>
                {metrics.map(metric => (
                  <td key={metric}>
                    {format(row.stats[metric].mean)}
                    {row.stats[metric].sd !== null && <small> ± {format(row.stats[metric].sd)}</small>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody></table></div>
          <p className="quiet-copy">
            Search time includes the simulated failed-attempt penalty. Forecast error uses physical free capacity just before arrival. Timing reflects this device and excludes external provider requests.
          </p>
        </section>

        <section className="panel benchmark">
          <h2>Frozen batch optimization</h2>
          <p>Up to 100 requests ranked against the initial snapshot, with the same zone limits for both methods.</p>
          <div className="table-wrap"><table><thead><tr><th>Strategy</th><th>Assigned</th><th>Cost (min)</th><th>Core (ms)</th></tr></thead><tbody>
            {result.batch.map(row => (
              <tr key={row.method}>
                <th>{row.method}</th><td>{row.assigned}</td><td>{format(row.totalCost)}</td><td>{format(row.latencyMs)}</td>
              </tr>
            ))}
          </tbody></table></div>
        </section>

        <details className="panel raw-data">
          <summary>Raw trials and experiment configuration</summary>
          <pre>{JSON.stringify({ config: result.config, results: result.results.map(({ trace: _trace, ...row }) => row) }, null, 2)}</pre>
        </details>
      </>}
    </main>
  );
}
