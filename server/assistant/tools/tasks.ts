import { z } from 'zod';
import { taskFilters, type TaskListResponse } from '../../../shared/tasks';
import { getLead } from '../../lead-query';
import { companyTaskSummary, visibleTasks } from '../../tasks';
import { refuse, type ToolContext } from '../tools';
import { taskRef } from '../task-refs';
import { companyId, companyLink, offset, page, read, type ReadArea } from './read';

function taskPage(ctx: ToolContext, data: TaskListResponse, start = 0) {
  const { overdue, today, upcoming, no_date, open, done } = data.counts;
  return page(
    'tasks',
    data.tasks,
    start,
    ({ id, lead_id, done_at, due_at }) => ({
      entity: { kind: 'task', id, label: 'Task #' + id, company_id: lead_id ?? undefined },
      // Titles stay out: an opaque ref lets a follow-up name the task without a number.
      item: {
        ref: taskRef(ctx.project.id, ctx.user.id, id),
        status: done_at ? 'done' : 'open',
        due_at,
        company_id: lead_id,
      },
      link:
        lead_id === null
          ? undefined
          : companyLink(lead_id, getLead(ctx.db, ctx.project, lead_id).created_at),
    }),
    { counts: { overdue, today, upcoming, no_date, open, done } },
  );
}

export const tasks: ReadArea = {
  name: 'tasks',
  summary:
    'Task counts, due dates, company links and a ref per task (titles are private). Use offset to continue. To complete, reopen or delete a task the person picked from this list, pass its ref as task_ref.',
  actions: {
    my_tasks: read(
      'My task list. Optional filter: all, open, done, overdue, today or upcoming. Counts cover all filters.',
      z.strictObject({ filter: z.enum(taskFilters).optional(), offset }),
      (ctx, args) =>
        taskPage(
          ctx,
          visibleTasks(
            ctx.db,
            ctx.project,
            ctx.user,
            { filter: args.filter, tz: ctx.tz },
            ctx.clock,
            undefined,
            null,
          ),
          args.offset,
        ),
    ),
    company_tasks: read(
      'Shared tasks for company_id or the open company.',
      z.strictObject({ company_id: companyId, offset }),
      (ctx, args) => {
        const id = args.company_id ?? ctx.companyId;
        if (id === null) return refuse('No company is open.');
        return taskPage(
          ctx,
          companyTaskSummary(ctx.db, ctx.project, id, ctx.tz, ctx.clock()),
          args.offset,
        );
      },
    ),
  },
};
