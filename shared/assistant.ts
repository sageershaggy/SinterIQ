import type { TodayPerson } from './today';

export interface DayItem {
  id: string;
  title: string;
  reason: string;
  count: number;
  href: string;
  action: string;
}

export interface DayBrief {
  person: TodayPerson;
  today: string;
  top: DayItem[];
  more: DayItem[];
  empty: string | null;
}
