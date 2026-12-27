import { defaultStage } from '../shared/stages';

// Other files build SQL from this while they load, so this file must import nothing from the server.
/**
 * The current stage of a company aliased `l`, New when no stage event has been recorded yet.
 * Used by lead list filters, facets, exports, analytics and team activity.
 */
export const stageSql =
  "COALESCE((SELECT s.to_status FROM lead_status_events s WHERE s.lead_id=l.id AND s.project_id=l.project_id ORDER BY s.id DESC LIMIT 1),'" +
  defaultStage +
  "')";
