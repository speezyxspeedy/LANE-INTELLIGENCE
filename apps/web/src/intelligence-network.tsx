import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';
import type { temporalExperiment } from '@lane/simulator';

type Experiment = ReturnType<typeof temporalExperiment>;

export function IntelligenceNetwork({ experiment }: { experiment: Experiment }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [minute, setMinute] = useState(0);
  const [speed, setSpeed] = useState(2);
  const [playing, setPlaying] = useState(true);
  const replay = experiment.replay;
  const at = experiment.start + minute * 60000;
  const zoneList = experiment.zones;
  const bound = 270;
  const events = replay?.events ?? [];

  useEffect(() => { setMinute(0); setPlaying(true); }, [experiment]);
  useEffect(() => {
    if (!playing || minute >= bound) return;
    const tick = setTimeout(() => setMinute(Math.min(bound, minute + speed)), 100);
    return () => clearTimeout(tick);
  }, [minute, speed, playing]);

  useEffect(() => {
    const surface = canvas.current;
    const context = surface?.getContext('2d');
    if (!surface || !context) return;
    context.clearRect(0, 0, surface.width, surface.height);
    context.fillStyle = '#132823';
    context.fillRect(0, 0, surface.width, surface.height);

    const origin = { x: 75, y: 128 };
    context.font = 'bold 12px sans-serif';

    zoneList.forEach((zone, index) => {
      const x = 180 + index * 138, y = index % 2 ? 165 : 78;
      const occupied = events.filter(item => item.zone === zone.id && item.succeeded && item.arrival <= at && item.departure > at).length;
      const incoming = events.filter(item => item.zone === zone.id && !item.cancelled && item.requestedAt <= at && at < item.arrival);
      const meanTraffic = incoming.length
        ? incoming.reduce((sum, item) => sum + (item.traffic ?? 0), 0) / incoming.length
        : 0;
      const hotspot = occupied >= Math.max(1, zone.capacity * 0.85) || meanTraffic >= 0.6;

      context.beginPath();
      context.moveTo(origin.x, origin.y);
      context.lineTo(x, y);
      context.strokeStyle = meanTraffic >= 0.55 ? '#c4554b' : meanTraffic >= 0.3 ? '#ce8c24' : '#47675b';
      context.lineWidth = hotspot ? 5 : 3;
      context.stroke();

      for (const item of incoming.slice(0, 16)) {
        const ratio = (at - item.requestedAt) / Math.max(1, item.arrival - item.requestedAt);
        context.beginPath();
        context.arc(origin.x + (x - origin.x) * ratio, origin.y + (y - origin.y) * ratio, 4.2, 0, Math.PI * 2);
        context.fillStyle = item.reassigned ? '#ffd36b' : '#ceefae';
        context.fill();
      }

      if (hotspot) {
        context.beginPath();
        context.arc(x, y, 20, 0, Math.PI * 2);
        context.strokeStyle = '#db8a66';
        context.lineWidth = 2;
        context.stroke();
      }

      context.beginPath();
      context.arc(x, y, 13, 0, Math.PI * 2);
      context.fillStyle = zone.access !== 'clear' ? '#727e86' : occupied >= zone.capacity ? '#c4554b' : occupied >= zone.capacity * 0.75 ? '#ce8c24' : '#8ec49d';
      context.fill();

      context.fillStyle = '#f0f6f3';
      context.fillText(zone.name, x - 34, y - 24);
      context.fillStyle = '#b5c8bc';
      context.fillText(`${occupied}/${zone.capacity} parked · ${Math.max(0, zone.capacity - occupied)} free`, x - 44, y + 29);
    });

    context.beginPath();
    context.arc(origin.x, origin.y, 9, 0, Math.PI * 2);
    context.fillStyle = '#c9efa0';
    context.fill();
    context.fillStyle = '#e5eee7';
    context.fillText('Trip origins', 20, 156);
    context.font = '11px sans-serif';
    context.fillStyle = '#ffd36b';
    context.fillText('● Reassigned', 20, 215);
    context.fillStyle = '#ceefae';
    context.fillText('● Direct', 110, 215);
    context.fillStyle = '#db8a66';
    context.fillText('◯ Hotspot', 175, 215);
  }, [minute, experiment]);

  const names = experiment.runs[0]?.map(row => row.name) ?? [];
  return (
    <section className="panel benchmark temporal-lab">
      <div className="section-title">
        <div>
          <h2>Reservation network</h2>
          <p>Schematic road-network simulation · minute {minute} · seed replay (synthetic demand)</p>
        </div>
        <div className="action-row">
          <button className="secondary" onClick={() => setPlaying(!playing)}>
            {playing ? <Pause size={15}/> : <Play size={15}/>} {playing ? 'Pause' : 'Play'}
          </button>
          <button className="secondary" onClick={() => { setMinute(0); setPlaying(false); }}>
            <RotateCcw size={15}/> Reset
          </button>
          <label>Speed
            <select aria-label="Simulation speed" value={speed} onChange={event => setSpeed(Number(event.target.value))}>
              {[1, 2, 5, 10].map(value => <option key={value} value={value}>{value}×</option>)}
            </select>
          </label>
        </div>
      </div>

      <canvas ref={canvas} width={730} height={240} aria-label="Schematic road links and vehicles moving toward reserved parking"/>
      <label className="simulation-slider">Simulation time
        <input type="range" min={0} max={bound} value={minute} onChange={event => { setPlaying(false); setMinute(Number(event.target.value)); }}/>
      </label>

      <div className="timeline" aria-label="Reserved windows in current replay">
        {zoneList.map(zone => (
          <div className="timeline-lane" key={zone.id}>
            <span>{zone.name}</span>
            <div>
              {events.filter(item => item.zone === zone.id && item.requestedAt <= at).slice(0, 45).map(item => (
                <i
                  key={item.id}
                  style={{
                    left: Math.min(99, (item.start - experiment.start) / 60000 / bound * 100) + '%',
                    width: Math.min(45, (item.end - item.start) / 60000 / bound * 100) + '%',
                  }}
                  title={'Request ' + item.id + ' · ' + (item.cancelled ? 'cancelled' : item.succeeded ? 'parked' : 'arrival failed')}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="table-wrap"><table><thead><tr>
        <th>Strategy</th><th>Parked</th><th>Conflicts</th><th>Rejected</th><th>Arrival failures</th>
        <th>Utilization</th><th>Search min</th><th>Walking m</th><th>Stress</th><th>Overstay min</th><th>Core ms</th>
      </tr></thead><tbody>{names.map(name => {
        const values = experiment.runs.flatMap(trial => trial.filter(item => item.name === name));
        return (
          <tr key={name}>
            <th>{name}</th>
            {(['parked', 'conflicts', 'rejected', 'noSpace', 'utilization', 'meanSearch', 'walking', 'stressViolations', 'overstayMinutes', 'latency'] as const)
              .map(metric => (
                <td key={metric}>
                  {((values.reduce((sum, item) => sum + item[metric], 0) / values.length) * (metric === 'utilization' ? 100 : 1)).toFixed(1)}
                  {metric === 'utilization' ? '%' : ''}
                </td>
              ))}
          </tr>
        );
      })}</tbody></table></div>
      <p className="quiet-copy">
        Values average identical seeded demand across trials. Simulated results are isolated from live city operations.
      </p>
    </section>
  );
}
