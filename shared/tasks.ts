export const taskFilters = ['all', 'open', 'overdue', 'today', 'upcoming', 'done'] as const;
export type TaskFilter = (typeof taskFilters)[number];

export interface TaskItem {
  id: number;
  project_id: number;
  lead_id: number | null;
  lead_name: string | null;
  owner_id: number;
  owner_name: string;
  /** True when the task owner's account has been soft-deleted (removed_at IS NOT NULL). */
  owner_removed: boolean;
  /** Display label for the owner: "Owner removed" when removed, otherwise owner_name. */
  owner_label: string;
  title: string;
  /** Stored UTC ISO date-time, or null for undated tasks. */
  due_at: string | null;
  /** Due date-time formatted in the workspace time zone, or "No date" when undated. */
  due_label: string;
  done_at: string | null;
  created_by_id: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface TaskCounts {
  overdue: number;
  today: number;
  upcoming: number;
  no_date: number;
  done: number;
  open: number;
}

export interface TaskListResponse {
  tasks: TaskItem[];
  counts: TaskCounts;
  filter: TaskFilter;
  tz: string;
}

export interface DueTaskSummary {
  id: number;
  lead_id: number | null;
  lead_name: string | null;
  title: string;
  due_at: string;
  overdue: boolean;
}
