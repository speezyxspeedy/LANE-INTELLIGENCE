import { compareId } from '../mathematics';
export type Option = { zoneId: string; cost: number };
export type Request = { id: string; options: Option[] };
export type Assignment = { driverId: string; zoneId: string; cost: number };

export function greedyBatch(requests: Request[], capacities: Record<string, number>): Assignment[] {
  const left = { ...capacities };
  return requests.flatMap(driver => {
    const option = driver.options.filter(choice => left[choice.zoneId] > 0 && Number.isFinite(choice.cost))
      .sort((a, b) => a.cost - b.cost || compareId(a.zoneId, b.zoneId))[0];
    if (!option) return [];
    left[option.zoneId]--;
    return [{ driverId: driver.id, ...option }];
  });
}

type Edge = { to: number; reverse: number; remaining: number; cost: number; assignment?: Assignment };

export function optimalBatch(requests: Request[], capacities: Record<string, number>): Assignment[] {
  const zones = Object.keys(capacities).sort(compareId);
  const zoneNodes = new Map(zones.map((zoneId, index) => [zoneId, requests.length + index + 1]));
  const sink = requests.length + zones.length + 1;
  const graph: Edge[][] = Array.from({ length: sink + 1 }, () => []);
  function edge(from: number, to: number, remaining: number, cost: number, assignment?: Assignment) {
    graph[from].push({ to, reverse: graph[to].length, remaining, cost, assignment });
    graph[to].push({ to: from, reverse: graph[from].length - 1, remaining: 0, cost: -cost });
  }
  zones.forEach(zone => edge(zoneNodes.get(zone)!, sink, Math.max(0, Math.floor(capacities[zone])), 0));
  requests.forEach((request, index) => {
    edge(0, index + 1, 1, 0);
    for (const option of request.options) {
      const node = zoneNodes.get(option.zoneId);
      if (node !== undefined && Number.isFinite(option.cost)) edge(index + 1, node, 1, option.cost, { driverId: request.id, ...option });
    }
  });
  for (;;) {
    const distances = Array<number>(graph.length).fill(Infinity);
    const parent: (readonly [number, Edge] | undefined)[] = Array(graph.length).fill(undefined);
    distances[0] = 0;
    for (let i = 1; i < graph.length; i++) {
      let changed = false;
      graph.forEach((edges, from) => {
        for (const e of edges) {
          const next = distances[from] + e.cost;
          if (e.to === 0 || e.remaining <= 0 || next >= distances[e.to] - 1e-9) continue;
          distances[e.to] = next;
          parent[e.to] = [from, e];
          changed = true;
        }
      });
      if (!changed) break;
    }
    if (!parent[sink]) break;
    let at = sink;
    while (at !== 0) {
      const [from, e] = parent[at]!;
      e.remaining--;
      graph[e.to][e.reverse].remaining++;
      at = from;
    }
  }
  return graph.flatMap(edges => edges.flatMap(e => e.assignment && e.remaining === 0 ? [e.assignment] : []));
}
