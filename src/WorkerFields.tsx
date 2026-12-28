import type { View, Worker } from '../shared/ai-workers';
import { weeklyOutlook } from '../shared/weekly-keep';
import { label } from './api';
import { ActionWithTip } from './ui';

function workerState(worker: Worker, view: View) {
  if (worker.state === 'removing') return 'No longer available';
  if (worker.state === 'signed_out') return 'Signed out';
  if (view.all_paused || worker.paused || worker.state === 'finishing') return 'Paused';
  return label(worker.state);
}

export function WorkerName({ worker, view }: { worker: Worker; view: View }) {
  return (
    <>
      {worker.name}
      {worker.usual_name !== worker.name && (
        <>
          {' '}
          <small className="worker-usual">({worker.usual_name})</small>
        </>
      )}{' '}
      · {workerState(worker, view)}
    </>
  );
}

export function renderWeeklyKeepField({
  shown,
  name,
  project,
  percent,
  onChange,
}: {
  shown?: Worker;
  name: string;
  project: number;
  percent: number;
  onChange: (value: number) => void;
}) {
  return (
    <>
      {' '}
      <ActionWithTip id="bulk.keep_percent">
        <label>
          Keep % of its week (0 to 90)
          <input
            type="number"
            aria-label={name + ' percent of the week to keep'}
            required
            min={0}
            max={90}
            value={Number.isNaN(percent) ? '' : percent}
            onChange={(e) => onChange(e.target.valueAsNumber)}
          />
        </label>
      </ActionWithTip>
      {shown && percent >= 0 && percent <= 90 && (
        <p className="bulk-outlook">{weeklyOutlook(shown, percent, project, Date.now())}</p>
      )}
    </>
  );
}
