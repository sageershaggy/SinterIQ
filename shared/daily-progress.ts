import type { EmailTargetRange } from './sending-policy';

export type DailyProgressState = 'behind' | 'done';

export interface MyDailyProgress {
  date: string;
  timezone: string;
  working_day: boolean;
  emails_sent: number;
  target: number | null;
  range: EmailTargetRange | null;
  state: DailyProgressState | null;
  capacity: number;
  mailboxes_ready: number;
  mailboxes_paused: number;
  shortfall: number;
}

export interface AdminDailyProgressRow {
  account_id: number;
  name: string;
  emails_sent: number;
  capacity: number;
  mailboxes_ready: number;
  mailboxes_paused: number;
  shortfall: number;
}

export interface AdminDailyProgress {
  date: string;
  timezone: string;
  working_day: boolean;
  target: number | null;
  range: EmailTargetRange | null;
  rows: AdminDailyProgressRow[];
}
