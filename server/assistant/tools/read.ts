import type { Entity } from '../followups';
import { z } from 'zod';
import { roles, type Role } from '../../../shared/roles';
import { getProject } from '../../lead-query';
import { HttpError } from '../../validation';
import { toolsEnabled } from '../guard';
import { refuse, type Result, type ToolContext } from '../tools';
import type { LinkTarget } from '../types';
import type { Area, AreaAction } from './registry';

export type ReadArea = Area<ToolContext, Result>;
export const offset = z.int().nonnegative().optional();
export const companyId = z.int().positive().optional();

export function read<T extends z.ZodType>(
  description: string,
  input: T,
  execute: (ctx: ToolContext, args: z.output<T>) => Result,
  allowed: readonly Role[] = roles,
): AreaAction<ToolContext, Result> {
  return {
    description,
    input,
    roles: allowed,
    run(ctx, args) {
      // The turn checks the live session (including View as). Resolve membership and
      // archive state here too, before any area query, even for a stale project object.
      try {
        const project = getProject(ctx.db, ctx.project.id, ctx.user);
        if (project.archived_at || !toolsEnabled(ctx.db, project.id, ctx.user.id).ok)
          return refuse('Tool not allowed.');
        return execute({ ...ctx, project }, args as z.output<T>);
      } catch (error) {
        if (error instanceof HttpError) return refuse('Record unavailable.');
        throw error;
      }
    },
  };
}

export function companyLink(id: number, createdAt: string): LinkTarget {
  return { view: 'leads', company_id: id, company_created_at: createdAt };
}

export function result(data: object, links: LinkTarget[] = []): Result {
  return { content: JSON.stringify(data), links };
}

// Keep whole rows, with links only to the returned companies. Never slice JSON or free text
// to meet the dispatcher budget. All callers project fixed fields and bound individual names.
export function page<T>(
  key: string,
  rows: T[],
  start: number,
  project: (row: T) => { item: object; link?: LinkTarget; entity?: Entity },
  summary: object = {},
): Result {
  const items: object[] = [];
  const entities: Entity[] = [];
  const links = new Map<number | null, LinkTarget>();
  let size = 0;
  for (const row of rows.slice(start, start + 30)) {
    const { item, link, entity } = project(row);
    size += JSON.stringify(item).length + 1;
    if (size > 11000) break;
    items.push(item);
    if (entity) entities.push(entity);
    if (link) links.set(link.company_id, link);
  }
  const next = start + items.length;
  const output = result(
    {
      ...summary,
      total: rows.length,
      [key]: items,
      next_offset: next < rows.length ? next : undefined,
    },
    [...links.values()],
  );
  if (entities.length) output.entities = entities;
  return output;
}
