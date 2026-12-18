import type { Express } from 'express';
import type { DB } from './database';
import { companyListFilter, getProject, leadQuerySchema } from './lead-query';
import { positiveId } from './validation';
import { resolveScorecardTimeZone, readProjectRevenueTargets } from './scorecard';
import { calendarDayInTimeZone, dayStartIsoInTimeZone } from '../shared/lead-filters';
import { expectedRevenueForMonth } from './deal-fields';
import { revenueBetween } from './revenue';
export function installPipelineSummary(app: Express, db: DB, clock: () => number) {
  app.get('/api/projects/:projectId/pipeline-summary', (req, res) => {
    const project = getProject(db, positiveId(req.params.projectId), req.user);
    const now = clock(),
      tz = resolveScorecardTimeZone(db, undefined),
      today = calendarDayInTimeZone(now, tz);
    const monday = calendarDayInTimeZone(now, tz, -((new Date(today).getUTCDay() + 6) % 7));
    const movement = {
      offers: { lead_status: 'PROPOSAL' },
      pushed: { pushed: 'yes' },
    };
    const moved = Object.fromEntries(
      Object.entries(movement).map(([key, filter]) => {
        const input = leadQuerySchema.parse({
          ...filter,
          entered_from: monday,
          entered_to: today,
          tz: tz.raw,
        });
        const { where, params } = companyListFilter(project, input, req.user, now, req.viewAs);
        return [
          key,
          db
            .prepare('SELECT count(*) FROM leads l WHERE ' + where)
            .pluck()
            .get(...params),
        ];
      }),
    );
    const [y, m, day] = today.split('-').map(Number);
    const [my, mm, md] = monday.split('-').map(Number);
    const outcomes = db
      .prepare(
        `SELECT count(*) FILTER(WHERE stage='WON') won,
       count(*) FILTER(WHERE stage='LOST') lost FROM opportunities WHERE project_id=?
       AND julianday(closed_at)>=julianday(?) AND julianday(closed_at)<julianday(?)`,
      )
      .get(
        project.id,
        dayStartIsoInTimeZone(my, mm, md, tz),
        dayStartIsoInTimeZone(y, m, day, tz, 1),
      );
    Object.assign(moved, outcomes);
    const months = [0, 1].map((i) => {
      const start = new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 10),
        end = new Date(Date.UTC(y, m + i, 0)).toISOString().slice(0, 10);
      const month = start.slice(0, 7);
      const won = revenueBetween(
        db,
        project.id,
        dayStartIsoInTimeZone(y, m + i, 1, tz),
        dayStartIsoInTimeZone(y, m + i + 1, 1, tz),
      ).revenue_added;
      return {
        month,
        targets: readProjectRevenueTargets(db, project.id, month),
        won,
        ...expectedRevenueForMonth(db, project.id, start, end, today),
      };
    });
    res.json({ months, moved, monday, today, tz: tz.raw });
  });
}
