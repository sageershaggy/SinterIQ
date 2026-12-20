export type SetupKey = 'company' | 'project' | 'mailbox' | 'import' | 'team';
export interface SetupState {
  steps: { key: SetupKey; title: string; done: boolean; skipped: boolean; detail: string }[];
  complete: boolean;
  dismissed: boolean;
  next_key: SetupKey | null;
  auto_open: boolean;
  project_id: number | null;
  training_ai_ready?: boolean;
}
