import type { Role } from './roles';
import type { SalesLeadRow, WorkingHours } from './sales';
import type { Stage } from './stages';
import type { Lead } from './types';

export interface TodayPerson {
  id: number;
  name: string;
  role: Role;
}

export interface TodayBrand {
  id: number;
  name: string;
  colour: string;
}

export interface TodayNoPersonRow {
  lead_id: number;
  name: string;
  stage: Stage;
  created_via: Lead['created_via'];
  industry: string;
  city: string;
  country: string;
  score: number | null;
  has_check: boolean;
  brand: TodayBrand | null;
  created_at: string;
}

export interface TodayTaskRow {
  lead_id: number;
  name: string;
  stage: Stage;
  assigned_to: number | null;
  has_check: boolean;
  score: number | null;
  brand_id: number | null;
  brand: TodayBrand | null;
  has_handoff: boolean;
  created_via: Lead['created_via'];
  industry: string;
  city: string;
  country: string;
  next_action_label: string;
}

export interface TodayTaskGroup {
  total: number;
  rows: TodayTaskRow[];
}

export interface TodayBdaRow {
  account_id: number;
  name: string;
  emails: number;
  calls: number;
  checked: number;
  to_check: number;
  given_to_sales: number;
}

export interface TodaySalesRow {
  account_id: number;
  name: string;
  calls_made: number;
  to_schedule: number;
  booked: number;
  offers: number;
  won: number;
}

interface TodayBase {
  due_tasks?: { total: number; rows: import('./tasks').DueTaskSummary[] };
  replies_waiting?: number;
  unassigned_count?: number;
  project_id: number;
  today: string;
  tz: string;
  person: TodayPerson;
}

export interface ManagerToday extends TodayBase {
  kind: 'manager';
  strip: Record<Stage, number>;
  no_person: {
    total: number;
    rows: TodayNoPersonRow[];
  };
  interested_today: number;
  interested_month: number;
  interested_target: number;
  bda: TodayBdaRow[];
  sales: TodaySalesRow[];
  sales_waiting: number;
}

export interface BdaToday extends TodayBase {
  kind: 'bda';
  emails_today: number;
  calls_today: number;
  calls_due: number;
  checked_today: number;
  waiting_check: number;
  ready_first_email: number;
  interested_today: number;
  interested_month: number;
  interested_target: number;
  tasks: {
    give_to_sales: TodayTaskGroup;
    check: TodayTaskGroup;
    ready: TodayTaskGroup;
  };
}

export interface SalesToday extends TodayBase {
  kind: 'sales';
  new_leads_count: number;
  to_schedule_count: number;
  calls_due_today_count: number;
  calls_made_today: number;
  offers_waiting_count: number;
  new_leads: SalesLeadRow[];
  calls_today: SalesLeadRow[];
  to_schedule: SalesLeadRow[];
  offers_waiting: SalesLeadRow[];
  sales_today_day: string;
  working_hours: WorkingHours;
  currencies: string[];
  sales_people: Array<{ id: number; name: string; open_count: number }>;
}

export type TodayData = ManagerToday | BdaToday | SalesToday;

/**
 * Pure button label helper aligned with task 1.11's next-action wording so Today rows
 * show the same action label as the company page.
 */
export function todayTaskActionLabel(row: {
  stage: Stage;
  has_check: boolean;
  brand_id: number | null;
  has_handoff: boolean;
}): string {
  if ((row.stage === 'REPLIED' || row.stage === 'AUDIT_SENT') && !row.has_handoff) {
    return 'Give to Sales';
  }
  if (row.stage === 'ASSIGNED') {
    return row.has_check ? 'Review qualification' : 'Check the company';
  }
  if (row.stage === 'QUALIFIED') {
    return 'Send email';
  }
  return 'Open';
}
