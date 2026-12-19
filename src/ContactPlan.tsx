import { useEffect, useState } from 'react';
import { Check, ClipboardList, Clock, Mail, Phone, SkipForward, Square } from 'lucide-react';
import type { ContactPlan as ContactPlanData, ContactPlanStepState } from '../shared/contact-rhythm';
import type { Lead } from '../shared/types';
import { api } from './api';
import './ContactPlan.css';

const stateLabels: Record<ContactPlanStepState, string> = {
  done: 'Done',
  next: 'Next',
  waiting: 'Waiting',
  skipped: 'Skipped',
};

/**
 * Contact plan strip on the company page, showing the steps of the company's current sequence
 * (or the workspace contact rhythm before one starts) with Done, Next, Waiting, and Skipped states.
 */
export function ContactPlan({
  base,
  lead,
  refresh = 0,
}: {
  base: string;
  lead: Lead;
  refresh?: number;
}) {
  const [plan, setPlan] = useState<ContactPlanData | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<ContactPlanData>(base + '/contact-plan')
      .then((data) => {
        if (!cancelled) setPlan(data);
      })
      .catch(() => {
        if (!cancelled) setPlan(null);
      });
    return () => {
      cancelled = true;
    };
  }, [base, lead.id, lead.revision, lead.outreach_status, refresh]);

  if (!plan || !plan.steps.length) return null;

  return (
    <section className="contact-plan" aria-label="Contact plan">
      <div className="contact-plan-header">
        <h3>Contact plan</h3>
        <span className="contact-plan-sub">
          {plan.enrollment_id ? plan.funnel_name || 'In sequence' : 'Not started yet'}
        </span>
      </div>
      <ol className="contact-plan-steps">
        {plan.steps.map((step) => (
          <li key={step.index} className={'contact-plan-step is-' + step.state}>
            <span className="contact-plan-step-icon" aria-hidden="true">
              {step.state === 'done' ? (
                <Check size={13} />
              ) : step.state === 'skipped' ? (
                <SkipForward size={13} />
              ) : step.channel === 'call' ? (
                <Phone size={13} />
              ) : step.channel === 'task' ? (
                <ClipboardList size={13} />
              ) : step.channel === 'stop' ? (
                <Square size={13} />
              ) : (
                <Mail size={13} />
              )}
            </span>
            <span className="contact-plan-step-body">
              <strong className="contact-plan-step-label">{step.label}</strong>
              <span className={'contact-plan-state is-' + step.state}>
                {step.state === 'waiting' && <Clock size={11} aria-hidden="true" />}
                {stateLabels[step.state]}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
