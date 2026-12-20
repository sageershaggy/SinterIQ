import { dispatchContext } from './ai-dispatch';
import type { DB, Secrets } from './database';
import { checkResolvedClientKeys, readProjectAiSecrets } from './project-ai';
import { getTavilyConfig } from './tavily';
import { getGooglePlacesConfig } from './google-places';
import { getJevKey } from './jev';
import { isInHouse, type ProjectIdentity } from './funding';

export function projectSearch(db: DB, secrets: Secrets, projectId: number) {
  const dispatch = dispatchContext(db, projectId, 'search');
  const client = dispatch.funding === 'project' ? projectId : null;
  const saved = client === null ? null : readProjectAiSecrets(db, secrets, client);
  if (saved) checkResolvedClientKeys(db, secrets, saved.tavily_key, saved.places_key);
  const funding: 'workspace' | 'project' = saved ? 'project' : 'workspace';
  return {
    dispatch,
    client,
    funding,
    tavilyKey: saved ? saved.tavily_key : getTavilyConfig(db, secrets).key,
    placesKey: saved ? saved.places_key : getGooglePlacesConfig(db, secrets).key,
    openRouterKey: () =>
      dispatch.source === 'workspace_key' && dispatch.inHouse ? getJevKey(db, secrets).key : '',
  };
}
export function searchStatus(db: DB, secrets: Secrets, id: number) {
  try {
    return projectSearch(db, secrets, id);
  } catch {
    const row = db.prepare('SELECT ai_uid FROM projects WHERE id=?').get(id) as ProjectIdentity;
    return { client: isInHouse(row) ? null : id, tavilyKey: '', placesKey: '' };
  }
}
export const missingTavily = "Add this project's Tavily key in Project settings.";
export const missingPlaces = "Add this project's Google Places key in Project settings.";
