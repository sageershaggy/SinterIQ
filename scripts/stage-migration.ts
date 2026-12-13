import Database from 'better-sqlite3';
import path from 'node:path';
import {
  planStageMigration,
  stageMigrationRules,
  stageMigrationRuleTarget,
  summarizeStageMigration,
} from '../server/stage-migration';
import { stages, type Stage } from '../shared/stages';

const USAGE = 'Usage: npm run stages:dry-run -- <path-to-innovista.db>';

function pad(value: string | number, width: number, right = false) {
  const s = String(value);
  return right ? s.padStart(width) : s.padEnd(width);
}

function run() {
  const arg = process.argv[2];
  if (!arg || arg.startsWith('-')) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const dbPath = path.resolve(arg);
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const plan = planStageMigration(db);
    const counts = summarizeStageMigration(plan);

    const projectNames = new Map<number, string>();
    const hasProjects = Boolean(
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").get(),
    );
    if (hasProjects) {
      const rows = db.prepare('SELECT id, name FROM projects ORDER BY id').all() as Array<{
        id: number;
        name: string;
      }>;
      for (const row of rows) projectNames.set(row.id, row.name);
    }

    console.log('Stage migration dry run (read-only): ' + dbPath);
    console.log('');
    console.log('By rule:');
    console.log(`${pad('Rule', 6)}  ${pad('Stage', 13)}  ${pad('Count', 7, true)}`);
    console.log(`${'-'.repeat(6)}  ${'-'.repeat(13)}  ${'-'.repeat(7)}`);
    for (const rule of stageMigrationRules) {
      console.log(
        `${pad(rule, 6)}  ${pad(stageMigrationRuleTarget[rule], 13)}  ${pad(counts.by_rule[rule], 7, true)}`,
      );
    }

    console.log('');
    console.log('By project:');
    const byProject = new Map<number, Map<Stage, number>>();
    for (const row of plan) {
      let map = byProject.get(row.projectId);
      if (!map) {
        map = new Map<Stage, number>();
        byProject.set(row.projectId, map);
      }
      map.set(row.to, (map.get(row.to) ?? 0) + 1);
    }
    if (byProject.size === 0) {
      console.log('  (no leads)');
    } else {
      for (const [projectId, stageMap] of [...byProject.entries()].sort((a, b) => a[0] - b[0])) {
        const label = projectNames.get(projectId) ?? 'Project #' + projectId;
        console.log(`Project #${projectId} — ${label}:`);
        console.log(`  ${pad('Stage', 13)}  ${pad('Count', 7, true)}`);
        console.log(`  ${'-'.repeat(13)}  ${'-'.repeat(7)}`);
        for (const stage of stages) {
          const n = stageMap.get(stage) ?? 0;
          if (n > 0) console.log(`  ${pad(stage, 13)}  ${pad(n, 7, true)}`);
        }
      }
    }

    console.log('');
    console.log(
      `Total leads: ${counts.total}, rows to write: ${counts.written}, unchanged: ${counts.total - counts.written}`,
    );
  } finally {
    db.close();
  }
}

try {
  run();
} catch (error) {
  console.error('Stage migration dry run failed:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
