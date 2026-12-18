import type { ReactNode } from 'react';
import type { FlowGuide } from '../shared/flow';
import { Path } from './ui';
import './FlowLine.css';

const workflow = ['Find', 'Assign', 'Check', 'Brand', 'Contact', 'Handoff', 'Sales'];

export function FlowLine({
  guide,
  compact,
  children,
}: {
  guide: FlowGuide;
  compact?: boolean;
  children?: ReactNode;
}) {
  const { step } = guide;
  return (
    <div className="company-guidance">
      <div className={'flow-line' + (step === null ? ' is-finished' : '')} role="status">
        <strong>{guide.title}</strong>
        <span>{guide.text}</span>
      </div>
      {children}
      {compact && step !== null && (
        <details className="company-workflow">
          <summary>Qualification workflow</summary>
          <Path
            label="Qualification workflow"
            steps={workflow.map((label, index) => ({
              label,
              stage: label,
              state: index + 1 === step ? 'current' : index + 1 < step ? 'done' : 'upcoming',
            }))}
          />
        </details>
      )}
    </div>
  );
}
