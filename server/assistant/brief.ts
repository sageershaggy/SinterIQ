import type { DayBrief, DayItem } from '../../shared/assistant';
import {
  calendarDayInTimeZone,
  dayStartIsoInTimeZone,
  emptyFacets,
  facetParams,
  parseTimeZone,
  type ParsedTimeZone,
  UNASSIGNED,
} from '../../shared/lead-filters';
import { formatShortDay } from '../../shared/sales';
import type { TodayPerson } from '../../shared/today';
import type { Project, User } from '../../shared/types';
import type { DB } from '../database';
import { readToday } from '../today';
import { readDayQueues, type DayQueues, type QueueHead } from './queues';

function callTime(at: string, tz: ParsedTimeZone) {
  const ms = Date.parse(at);
  if (tz.kind === 'offset') return new Date(ms + tz.minutes * 60_000).toISOString().slice(11, 16);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz.zone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(ms);
}

export function rankDay(
  queues: DayQueues,
  person: TodayPerson,
  today: string,
  projectId: number,
  tz: ParsedTimeZone,
): DayBrief {
  const items: DayItem[] = [];
  const base = `#projects/${projectId}`;
  const unclaimed = '/sales?tab=new&who=all';
  const { bda, sales, manager, inbox_waiting } = queues;

  function list(id: string, count: number, title: string, reason: string, path: string) {
    if (count) items.push({ id, count, title, reason, href: base + path, action: 'Show' });
  }

  function company(
    id: string,
    { first, count }: QueueHead,
    title: (name: string) => string,
    reason: string,
    listPath?: string,
  ) {
    if (!first || !count) return;
    items.push({
      id,
      count,
      title: title(first.name),
      reason: count > 1 ? `${reason} ${count - 1} more like this.` : reason,
      href: base + (listPath ?? `/leads/${first.lead_id}/profile`),
      action: listPath ? 'Show' : 'Open',
    });
  }

  function companies(assignee: string, stage: 'NEW' | 'ASSIGNED') {
    const params = facetParams(
      { ...emptyFacets, assignee: [assignee], lead_status: [stage] },
      tz.raw,
    );
    return '/leads?' + new URLSearchParams(params);
  }

  if (manager) {
    const { count, first } = manager.waiting_for_sales;
    list(
      'waiting_for_sales',
      count,
      count === 1
        ? `${first?.name} needs a Sales person`
        : `${count} companies need a Sales person`,
      'Nobody in Sales has taken them.',
      unclaimed,
    );
  }
  if (person.role !== 'sales') {
    list(
      'replies',
      inbox_waiting,
      inbox_waiting === 1 ? 'Answer 1 reply' : `Answer ${inbox_waiting} replies`,
      'People are waiting for an answer.',
      '/inbox',
    );
  }
  if (bda) {
    company(
      'hand_over',
      bda.to_hand_over,
      (name) => `Review ${name}'s reply`,
      'If they are interested, give them to Sales.',
    );
    list(
      'calls_due',
      bda.calls_due,
      bda.calls_due === 1 ? 'Make 1 call' : `Make ${bda.calls_due} calls`,
      'Due today or late.',
      '/calls',
    );
    company(
      'review_check',
      bda.review_check,
      (name) => `Decide on ${name}`,
      'The check is finished and needs your decision.',
    );
    company(
      'first_email',
      bda.first_email,
      (name) => `Send the first email to ${name}`,
      'Qualified and ready to contact.',
    );
    company(
      'choose_brand',
      bda.choose_brand,
      (name) => `Choose a brand for ${name}`,
      'It is needed before the first email.',
    );
    company('to_check', bda.to_check, (name) => `Check ${name}`, 'Next on your list.');
  }
  if (sales) {
    const { overdue, later_today } = sales;
    if (overdue.at) {
      const day = calendarDayInTimeZone(Date.parse(overdue.at), tz);
      const when = (day === today ? '' : formatShortDay(day) + ', ') + callTime(overdue.at, tz);
      company(
        'overdue_call',
        overdue,
        (name) => `Call ${name}`,
        `This was booked for ${when}.`,
      );
    }
    if (later_today.at) {
      const time = callTime(later_today.at, tz);
      company('call_today', later_today, (name) => `Call ${name} at ${time}`, 'Booked for today.');
    }
    company(
      'take',
      sales.take,
      (name) => `Take ${name}`,
      'No Sales person has them yet.',
      unclaimed,
    );
    company(
      'book_call',
      sales.book,
      (name) => `Book a call with ${name}`,
      'Given to you and not booked yet.',
      '/sales?tab=schedule&who=mine',
    );
    company(
      'offer',
      sales.offer,
      (name) => `Follow up the offer to ${name}`,
      'Waiting for an answer.',
      '/sales?tab=offer&who=mine',
    );
  }
  if (manager) {
    const { no_person, slowest_bda } = manager;
    list(
      'no_person',
      no_person.count,
      no_person.count === 1 ? 'Assign 1 company' : `Assign ${no_person.count} companies`,
      'Nobody is working on them.',
      companies(UNASSIGNED, 'NEW'),
    );
    if (slowest_bda) {
      const { name, count, account_id, oldest } = slowest_bda;
      const date = formatShortDay(calendarDayInTimeZone(Date.parse(oldest), tz));
      list(
        'slowest_bda',
        count,
        `${name} has ${count} ${count === 1 ? 'company' : 'companies'} to check`,
        `The oldest has waited since ${date}.`,
        companies(String(account_id), 'ASSIGNED'),
      );
    }
  }

  const empty =
    person.role === 'admin' && queues.companies === 0
      ? 'Add your first companies to get started.'
      : 'You are all caught up.';
  return {
    person,
    today,
    top: items.slice(0, 3),
    more: items.slice(3),
    empty: items.length ? null : empty,
  };
}

export function readBrief(
  db: DB,
  project: Project,
  viewer: User,
  options: { person?: string; tz?: string },
  clock: () => number = Date.now,
): DayBrief {
  const now = clock();
  const day = readToday(db, project, viewer, options, () => now);
  const tz = parseTimeZone(day.tz)!;
  const [year, month, date] = day.today.split('-').map(Number);
  const queues = readDayQueues(db, project, day.person, {
    now,
    today: day.today,
    dayStart: dayStartIsoInTimeZone(year, month, date, tz),
    dayEnd: dayStartIsoInTimeZone(year, month, date, tz, 1),
  });
  return rankDay(queues, day.person, day.today, project.id, tz);
}
