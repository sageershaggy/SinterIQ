import type { Result, ToolContext } from '../tools';
import type { Area } from './registry';

/*
 * The area tools the Assistant may use, in the order the model sees them. Each area lives in its own
 * file next to this one and is added here. Areas start empty: read and proposal actions are added
 * area by area, each with its own tests (Task 4 and Task 5 of the API-as-tools plan).
 */
export const areas: Area<ToolContext, Result>[] = [];
