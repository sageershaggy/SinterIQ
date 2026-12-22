import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { Lead } from '../../shared/types';
import { pageTitles } from '../../shared/project-nav';
import { stageLabels, type Stage } from '../../shared/stages';
import { api } from '../api';
import { TipButton } from '../ui/InfoTip';
import type { PageContext } from './pageContext';

export function contextLabel(
  view: PageContext['view'],
  company: { name: string; status: string } | null,
): { record: string; detail: string | null } {
  if (company)
    return {
      record: company.name,
      detail: Object.hasOwn(stageLabels, company.status)
        ? stageLabels[company.status as Stage]
        : null,
    };
  return { record: pageTitles[view] ?? 'This page', detail: null };
}

function useCompany(projectId: number, companyId: number | null) {
  const [company, setCompany] = useState<{ id: number; name: string; status: string } | null>(
    null,
  );
  useEffect(() => {
    if (companyId === null) return;
    const controller = new AbortController();
    api<Lead>(`/projects/${projectId}/leads/${companyId}`, { signal: controller.signal })
      .then((lead) => {
        if (!controller.signal.aborted)
          setCompany({ id: companyId, name: lead.name, status: lead.status });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [projectId, companyId]);
  return company && company.id === companyId ? company : null;
}

/** "On: <record> · <stage>": what Ask IMT uses from the open page. */
export function ContextChip({
  page,
  detached,
  onDetach,
}: {
  page: PageContext;
  detached: boolean;
  onDetach?: () => void;
}) {
  const company = useCompany(page.project_id, page.company_id);
  const usesCompany = page.company_id !== null && !detached;
  const { record, detail } = contextLabel(
    page.view,
    usesCompany ? (company ?? { name: 'This company', status: '' }) : null,
  );
  return (
    <div className="assistant-context">
      <span className="assistant-context-chip">
        <span>
          On: <strong>{record}</strong>
          {detail && <> · {detail}</>}
        </span>
        {usesCompany && onDetach && (
          <TipButton
            tip="Ask without this company. Opening another company uses it again."
            type="button"
            className="assistant-context-remove"
            aria-label={`Stop using ${company?.name ?? 'this company'} in Ask IMT`}
            onClick={onDetach}
          >
            <X size={14} aria-hidden="true" />
          </TipButton>
        )}
      </span>
      <span className="assistant-context-note">Follows you across pages</span>
    </div>
  );
}
