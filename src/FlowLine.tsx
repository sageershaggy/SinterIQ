import type { FlowGuide } from '../shared/flow';
import './FlowLine.css';

/**
 * The "Step n of 7" (or "Finished") banner directly under the company header, explaining where
 * the company sits in the seven-step process and what happens next.
 */
export function FlowLine({ guide }: { guide: FlowGuide }) {
  return (
    <div
      className={'flow-line' + (guide.step === null ? ' is-finished' : '')}
      role="status"
    >
      <strong>{guide.title}</strong>
      <span>{guide.text}</span>
    </div>
  );
}
