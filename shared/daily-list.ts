/**
 * Daily list (server/daily-list.ts): the companies the daily share handed out on one day, each
 * with a status worked out from data IMT already stores. Read-only. No contact details.
 */

export const dailyListStatuses = ['not_started', 'in_progress', 'needs_repair'] as const;
export type DailyListStatus = (typeof dailyListStatuses)[number];

export const dailyListStatusLabels: Record<DailyListStatus, string> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  needs_repair: 'Needs repair',
};

export interface DailyListRow {
  lead_id: number;
  name: string;
  country: string;
  score: number | null;
  /** Who the daily share handed the company to on that day. */
  handed_to: string;
  status: DailyListStatus;
}

export interface DailyListPerson {
  id: number;
  name: string;
}

export interface DailyListData {
  /** Workspace calendar days, so the page can label them Today and Yesterday. */
  today: string;
  yesterday: string;
  /** Days with hand-outs the viewer may see, newest first, at most 30. */
  days: string[];
  /** The chosen day, or null when nothing was ever handed out. */
  day: string | null;
  /** 'all' or the one person a Manager chose. Everyone else always gets their own id. */
  person: 'all' | number;
  /** People with hand-outs in this project, for the Manager's filter. Empty for everyone else. */
  people: DailyListPerson[];
  counts: Record<DailyListStatus, number>;
  rows: DailyListRow[];
}
