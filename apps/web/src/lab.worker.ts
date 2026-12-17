import { experiment, type Experiment } from '@lane/simulator';
self.onmessage = (event: MessageEvent<Experiment>) => {
  try { self.postMessage({ result: experiment(event.data) }); }
  catch (error) { self.postMessage({ error: String(error) }); }
};
