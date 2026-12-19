import { suggestedBrand, type Brand } from './brands';
import type { Role } from './roles';
import { defaultStage, type Stage } from './stages';
import type { Lead } from './types';

export type FlowAction =
  | 'assign'
  | 'take'
  | 'check'
  | 'qualify_or_not'
  | 'choose_brand'
  | 'send_first_email'
  | 'contact_again'
  | 'give_to_sales'
  | 'take_sales'
  | 'schedule_call'
  | 'call_result'
  | 'won_lost_later'
  | 'open_deal'
  | 'reopen';

export interface FlowGuide {
  step: 2 | 3 | 4 | 5 | 6 | 7 | null;
  title: string;
  text: string;
  action: { id: FlowAction; label: string } | null;
  chip: string | null;
}

export interface FlowSales {
  owner_id: number | null;
  owner_name?: string | null;
  step?: string | null;
  later_on?: string | null;
  next_call_at?: string | null;
}

export interface FlowInput {
  stage: Stage;
  assigned_to: number | null;
  assigned_to_name?: string | null;
  has_check: boolean;
  first_email_ready?: boolean;
  follow_up_due?: Lead['follow_up_due'];
  score?: number | null;
  brand_id?: number | null;
  brand_name?: string | null;
  suggested_brand_name?: string | null;
  sales?: FlowSales | null;
  not_a_fit_reason?: string | null;
}

export const FLOW_READ_ONLY_TIP = 'Read-only while viewing as someone else';

const salesActions: ReadonlySet<FlowAction> = new Set([
  'take_sales',
  'schedule_call',
  'call_result',
  'won_lost_later',
  'open_deal',
]);

/** True when the action belongs to Sales leads (task 1.9). */
export function isSalesFlowAction(action: FlowAction): boolean {
  return salesActions.has(action);
}

/**
 * Hash route for actions owned by Sales leads (task 1.9). Kept in one shared helper so 1.9's
 * dialogs and routes can be wired in one place after merge without calling 1.9's API here.
 */
export function flowActionHref(action: FlowAction, projectId: number): string | null {
  return salesActions.has(action) ? `#projects/${projectId}/sales` : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

function formatLaterDate(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${day} ${MONTHS[month - 1]} ${year}`;
    }
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return `${parsed.getUTCDate()} ${MONTHS[parsed.getUTCMonth()]} ${parsed.getUTCFullYear()}`;
    }
  }
  return trimmed;
}

function formatCallTime(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      const day = DAYS[parsed.getUTCDay()];
      const date = parsed.getUTCDate();
      const month = MONTHS[parsed.getUTCMonth()];
      const hh = pad2(parsed.getUTCHours());
      const mm = pad2(parsed.getUTCMinutes());
      return `${day} ${date} ${month}, ${hh}:${mm}`;
    }
  }
  return trimmed;
}

/** Builds `FlowInput` from a lead payload and the workspace's brands list. */
export function flowInputFromLead(lead: Lead, brands: readonly Brand[]): FlowInput {
  const stage: Stage = lead.stage || lead.pipeline_status || defaultStage;
  const has_check = Boolean(lead.latest_run_id && !lead.stale);
  const brand_id = lead.brand_id ?? null;
  const brand_name =
    brand_id !== null ? (brands.find((b) => b.id === brand_id)?.name ?? null) : null;
  const suggestedId =
    lead.brand?.suggested ?? lead.brand?.in_use ?? suggestedBrand(lead.service_fit, brands);
  const suggested_brand_name =
    suggestedId !== null ? (brands.find((b) => b.id === suggestedId)?.name ?? null) : null;

  const sales: FlowSales | null =
    lead.sales ??
    (lead.handoff
      ? {
          owner_id: lead.handoff.owner?.id ?? null,
          owner_name: lead.handoff.owner?.name ?? null,
          step: null,
          later_on: null,
          next_call_at: null,
        }
      : lead.has_handoff
        ? { owner_id: null, owner_name: null, step: null, later_on: null, next_call_at: null }
        : null);

  const notFitChange = (lead.stage_changes || lead.pipeline_changes || []).find(
    (c) => c.to_status === 'NOT_A_FIT',
  );

  return {
    stage,
    assigned_to: lead.assigned_to,
    assigned_to_name: lead.assigned_to_name ?? null,
    has_check,
    follow_up_due: lead.follow_up_due,
    first_email_ready: lead.status === 'QUALIFIED' && lead.is_first_email === true,
    score: lead.score,
    brand_id,
    brand_name,
    suggested_brand_name,
    sales,
    not_a_fit_reason: notFitChange?.reason?.trim() || null,
  };
}

// Releasing a company clears its owner without undoing the Assigned stage.
export function needsAssignment(stage: Stage | undefined, owner: number | null) {
  return (stage === 'NEW' || stage === 'ASSIGNED') && owner === null;
}

/**
 * Pure company-header rule: returns "Step n of 7: …" (or "Finished"), the helper line under it,
 * and either the viewer's single primary action or a status chip naming who has the company.
 * Display only — every action's own server route enforces role, project, stage and gate.
 */
export function flowGuide(lead: FlowInput, viewer: { id: number; role: Role }): FlowGuide {
  const isManager = viewer.role === 'admin';
  const isBda = viewer.role === 'researcher';
  const isSales = viewer.role === 'sales';

  const ownerName = lead.assigned_to_name?.trim() || null;
  const isMyBda = isBda && lead.assigned_to !== null && lead.assigned_to === viewer.id;
  const bdaOtherChip = ownerName ? 'With ' + ownerName : 'With business development';

  const hasHandoff = Boolean(lead.sales);
  const salesOwnerId = lead.sales?.owner_id ?? null;
  const salesOwnerName = lead.sales?.owner_name?.trim() || null;
  const isMySales = isSales && salesOwnerId !== null && salesOwnerId === viewer.id;
  const salesChip = salesOwnerName
    ? 'With Sales: ' + salesOwnerName
    : 'With Sales: waiting to be taken';

  const bdaActionOrChip = (
    id: FlowAction,
    label: string,
  ): Pick<FlowGuide, 'action' | 'chip'> => {
    if (isManager || isMyBda) return { action: { id, label }, chip: null };
    if (isBda) return { action: null, chip: bdaOtherChip };
    return { action: null, chip: 'With business development' };
  };

  switch (needsAssignment(lead.stage, lead.assigned_to) ? 'NEW' : lead.stage) {
    case 'NEW': {
      const action = isManager
        ? { id: 'assign' as const, label: 'Assign' }
        : isBda
          ? { id: 'take' as const, label: 'Take it' }
          : null;
      return {
        step: 2,
        title: 'Step 2 of 7: Assign',
        text: 'Give this company to one person in business development.',
        action,
        chip: null,
      };
    }

    case 'ASSIGNED': {
      if (!lead.has_check) {
        return {
          step: 3,
          title: 'Step 3 of 7: Check',
          text: 'Run the DNA check. Emails and calls stay locked until it is qualified.',
          ...bdaActionOrChip('check', 'Check the company'),
        };
      }
      const text =
        lead.score !== null && lead.score !== undefined
          ? `The score is ${lead.score}. Qualify, mark as not a fit, or request research.`
          : 'Qualify, mark as not a fit, or request research.';
      return {
        step: 3,
        title: 'Step 3 of 7: Check',
        text,
        ...bdaActionOrChip('qualify_or_not', 'Review qualification'),
      };
    }

    case 'QUALIFIED': {
      if (!lead.has_check) {
        return {
          step: 3,
          title: 'Step 3 of 7: Check again',
          text: 'Check this company again before contacting it.',
          ...bdaActionOrChip('check', 'Check the company again'),
        };
      }
      if (lead.first_email_ready === false) {
        return {
          step: 3,
          title: 'Step 3 of 7: Review qualification',
          text: 'Review the decision and previous emails before contacting this company.',
          ...bdaActionOrChip('qualify_or_not', 'Review qualification'),
        };
      }
      const hasBrand = lead.brand_id !== null && lead.brand_id !== undefined;
      if (!hasBrand) {
        const suggested = (lead.suggested_brand_name ?? lead.brand_name)?.trim();
        const leadIn = suggested ? `The CRM suggests ${suggested}.` : 'Choose the brand.';
        return {
          step: 4,
          title: 'Step 4 of 7: Choose the brand',
          text: `${leadIn} Then send the first email.`,
          ...bdaActionOrChip('choose_brand', 'Choose the brand'),
        };
      }
      const chosen = lead.brand_name?.trim();
      const leadIn = chosen ? `${chosen} is chosen.` : 'Brand is chosen.';
      return {
        step: 4,
        title: 'Step 4 of 7: Choose the brand',
        text: `${leadIn} Then send the first email.`,
        ...bdaActionOrChip('send_first_email', 'Send first email'),
      };
    }

    case 'CONTACTED':
      if (lead.follow_up_due === null)
        return {
          step: 5,
          title: 'Step 5 of 7: Contact',
          text: 'No follow-up is due in the contact plan.',
          action: null,
          chip: null,
        };
      if (lead.follow_up_due)
        return {
          step: 5,
          title: 'Step 5 of 7: Contact',
          text: 'The next step in the contact plan is due.',
          ...bdaActionOrChip('contact_again', lead.follow_up_due === 'call' ? 'Make a call' : 'Follow up by email'),
        };
      return {
        step: 5,
        title: 'Step 5 of 7: Contact',
        text: 'Email, then phone, then the image, then the video. When they say yes, give them to Sales.',
        ...bdaActionOrChip('contact_again', 'Contact again'),
      };

    case 'REPLIED':
    case 'AUDIT_SENT': {
      if (!hasHandoff) {
        return {
          step: 6,
          title: 'Step 6 of 7: Give to Sales',
          text: 'They answered. If they are interested, give them to Sales.',
          ...bdaActionOrChip('give_to_sales', 'Give to Sales'),
        };
      }
      if (salesOwnerId === null) {
        return {
          step: 7,
          title: 'Step 7 of 7: Call and offer',
          text: 'Waiting for someone in Sales to take it. Next: schedule a call.',
          action: isManager
            ? { id: 'schedule_call', label: 'Schedule call' }
            : isSales
              ? { id: 'take_sales', label: 'Take' }
              : null,
          chip: isBda ? 'With Sales: waiting to be taken' : null,
        };
      }
      const leadIn = salesOwnerName ? `With ${salesOwnerName} in Sales.` : 'With Sales.';
      return {
        step: 7,
        title: 'Step 7 of 7: Call and offer',
        text: `${leadIn} Next: schedule a call.`,
        action:
          isManager || isMySales ? { id: 'schedule_call', label: 'Schedule call' } : null,
        chip: isManager || isMySales ? null : salesChip,
      };
    }

    case 'CALL_BOOKED': {
      const when = formatCallTime(lead.sales?.next_call_at);
      const text =
        salesOwnerName && when
          ? `${salesOwnerName} has the call. Call ${when}.`
          : salesOwnerName
            ? `${salesOwnerName} has the call.`
            : when
              ? `Call ${when}.`
              : 'A call is booked.';
      return {
        step: 7,
        title: 'Step 7 of 7: Call and offer',
        text,
        action: isManager || isMySales ? { id: 'call_result', label: 'Call result' } : null,
        chip: isManager || isMySales ? null : salesChip,
      };
    }

    case 'PROPOSAL':
      return {
        step: 7,
        title: 'Step 7 of 7: Call and offer',
        text: 'The offer is with them. Mark it won, lost or later.',
        action:
          isManager || isMySales ? { id: 'won_lost_later', label: 'Won, lost or later' } : null,
        chip: isManager || isMySales ? null : salesChip,
      };

    case 'LATER': {
      const laterDate = formatLaterDate(lead.sales?.later_on);
      const text = laterDate
        ? salesOwnerName
          ? `Call again on ${laterDate}, ${salesOwnerName}.`
          : `Call again on ${laterDate}. No one in Sales has it.`
        : salesOwnerName
          ? `Call again later, ${salesOwnerName}.`
          : 'Call again later. No one in Sales has it.';
      const canAct = isManager || isMySales || (isSales && salesOwnerId === null);
      return {
        step: 7,
        title: 'Step 7 of 7: Call and offer',
        text,
        action: canAct ? { id: 'schedule_call', label: 'Schedule call' } : null,
        chip: canAct ? null : salesChip,
      };
    }

    case 'WON':
      return {
        step: null,
        title: 'Finished',
        text: 'Won. The deal is saved on the Sales panel.',
        action: isManager || isMySales ? { id: 'open_deal', label: 'Open deal' } : null,
        chip: null,
      };

    case 'LOST':
      return {
        step: null,
        title: 'Finished',
        text: 'Lost. The reason is saved on the Sales panel.',
        action: isManager || isMySales ? { id: 'open_deal', label: 'Open deal' } : null,
        chip: null,
      };

    case 'NOT_A_FIT': {
      const reason = lead.not_a_fit_reason?.trim();
      return {
        step: null,
        title: 'Finished',
        text: reason ? `Marked not a fit: ${reason}` : 'Marked not a fit.',
        action: isManager ? { id: 'reopen', label: 'Reopen' } : null,
        chip: null,
      };
    }
  }
}
