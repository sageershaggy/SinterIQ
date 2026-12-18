export const taskFilters = ['all', 'open', 'overdue', 'today', 'upcoming', 'done'] as const;
export type TaskFilter = (typeof taskFilters)[number];

export interface TaskItem {
  id: number;
  project_id: number;
  lead_id: number | null;
  lead_name: string | null;
  owner_id: number;
  owner_name: string;
  title: string;
  due_at: string | null;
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
