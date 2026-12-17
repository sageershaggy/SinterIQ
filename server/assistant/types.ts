import type { View } from '../../shared/project-nav';

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export type ChatMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls: ToolCall[]; provider_data?: unknown }
  | { role: 'tool'; tool_call_id: string; content: string };
export interface LinkTarget {
  view: View;
  company_id: number | null;
  company_created_at: string | null;
}
