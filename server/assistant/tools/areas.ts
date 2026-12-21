import type { Result, ToolContext } from '../tools';
import type { Area } from './registry';

import { activity } from './activity';
import { calls } from './calls';
import { campaigns } from './campaigns';
import { inbox } from './inbox';
import { sequences } from './sequences';
import { tasks } from './tasks';
import { team } from './team';

export const areas: Area<ToolContext, Result>[] = [
  tasks,
  calls,
  campaigns,
  sequences,
  inbox,
  team,
  activity,
];
