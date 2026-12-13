import type { DB } from './database';

/**
 * Boot-time website fetching for the legacy Sintertechnik starter project was removed in IMT v2
 * (task 0.4). Fresh installs start empty and capture sources only on explicit user action.
 */
export async function bootstrapWebsite(_db: DB): Promise<void> {}
