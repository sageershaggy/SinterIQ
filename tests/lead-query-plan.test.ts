import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Project } from '../shared/types';
import { leadStatusFilters } from '../shared/types';
import { leadFilter, leadQuerySchema } from '../server/lead-query';
import { fixture } from './unavailable-fixture';

// One filter that read every check of the project for each company held up the whole app for minutes.
test('no Companies filter reads all checks of a project for each company', (t) => {
  const { db } = fixture(t);
  const project = db.prepare('SELECT * FROM projects WHERE id=1').get() as Project;
  for (const status of leadStatusFilters) {
    const { where, params } = leadFilter(project, leadQuerySchema.parse({ status }), 1);
    const plan = db.prepare('EXPLAIN QUERY PLAN SELECT COUNT(*) FROM leads l WHERE ' + where)
      .all(...params) as { detail: string }[];
    for (const { detail } of plan)
      assert.doesNotMatch(detail, /runs_project_created|SCAN (?:q|r)\b/, status + ': ' + detail);
  }
});
