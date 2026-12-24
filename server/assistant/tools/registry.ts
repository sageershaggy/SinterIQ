import { z } from 'zod';
import type { Role } from '../../../shared/roles';
import type { ToolSpec } from '../types';

/*
 * One fixed tool per area (for example "tasks"), whose argument names an action inside that area.
 * The tool names never change, so a live engine session registered once at the start of a turn
 * keeps working, and the model sees a handful of area tools instead of every action. The role's
 * allowed actions are checked again here on every call, before anything runs.
 */

export interface AreaAction<Ctx, Res> {
  description: string;
  input: z.ZodType;
  roles: readonly Role[];
  run(ctx: Ctx, args: unknown): Res;
}

export interface Area<Ctx, Res> {
  name: string;
  summary: string;
  actions: Record<string, AreaAction<Ctx, Res>>;
}

export function actionsFor<Ctx, Res>(area: Area<Ctx, Res>, role: Role): string[] {
  return Object.entries(area.actions)
    .filter(([, action]) => action.roles.includes(role))
    .map(([name]) => name);
}

export function areaSpec<Ctx, Res>(area: Area<Ctx, Res>, role: Role): ToolSpec | null {
  const names = actionsFor(area, role);
  if (!names.length) return null;
  const lines = names.map((name) => `- ${name}: ${area.actions[name].description}`);
  return {
    name: area.name,
    description: [area.summary, 'Choose one action and give its arguments in args.', ...lines].join(
      '\n',
    ),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: names },
        args: { type: 'object' },
      },
    },
  };
}

const call = z.strictObject({ action: z.string().max(60), args: z.unknown().optional() });

export function runArea<Ctx, Res>(
  area: Area<Ctx, Res>,
  role: Role,
  ctx: Ctx,
  raw: unknown,
  refuse: (error: string, expected?: object) => Res,
): Res {
  const parsed = call.safeParse(raw);
  if (!parsed.success) return refuse('Invalid arguments.', z.toJSONSchema(call));
  const { action, args } = parsed.data;
  // Own property only, so names like "constructor" never reach an action.
  if (!Object.hasOwn(area.actions, action))
    return refuse('Unknown action.', { action: actionsFor(area, role) });
  const chosen = area.actions[action];
  if (!chosen.roles.includes(role)) return refuse('Tool not allowed.');
  const input = chosen.input.safeParse(args ?? {});
  if (!input.success) return refuse('Invalid arguments.', { args: z.toJSONSchema(chosen.input) });
  return chosen.run(ctx, input.data);
}
