export const shotIds = ['s1', 's3', 's4', 's5'] as const;
export type ShotId = (typeof shotIds)[number];
export const isFlow = (id: ShotId) => id === 's1' || id === 's4';
export const uploadLimit = 50_000_000;
// The two voice-over captions allow a longer phrase than the on-camera dialogue.
export const flowNarrationLimit = 58;
export const flowLogoLimit = 200 * 1024; // Maximum stored PNG in brand-logo.ts.
export const assemblyFailure =
  'The video could not be assembled. Try again; if it fails again, tell the Manager.';
export class FlowValidationError extends Error {}
// IDs are persisted in script_json. They never depend on the order of a brand's services.
export const flowServices = {
  1: 'AI Agents & Chatbots',
  2: 'AI Workflow Automation & Integration',
  3: 'Web Design & Development',
  4: 'UI/UX & Solution Engineering',
  5: 'Digital Marketing & SEO',
  6: 'Graphic Design & Video',
  7: 'Virtual Admin Support',
  8: 'Digital Project Management',
} as const;
export type StoryType = keyof typeof flowServices;
export function storyType(service: string): StoryType | undefined {
  return (Object.keys(flowServices).map(Number) as StoryType[]).find(
    (id) => flowServices[id].toLowerCase() === service.trim().toLowerCase(),
  );
}
export const internalStory = (id: StoryType) => id === 2 || id === 7 || id === 8;
export function openingBand(type: StoryType, demo: FlowDemo) {
  if (internalStory(type)) return 'Owner review';
  return demo.day ? [demo.day, demo.plainFact].filter(Boolean).join(' · ') : 'Enquiry';
}
export function flowBand(id: StoryType, channel = 'Message') {
  return {
    1: channel + ' intake demo',
    2: 'Workflow demo',
    3: 'Website concept',
    4: 'App concept',
    5: 'Search demo',
    6: 'Content concept',
    7: 'Admin desk demo',
    8: 'Project board demo',
  }[id];
}
export const inputChannels = ['Email', 'Web form', 'Spreadsheet row', 'Message'] as const;
export const lanes = ['To do', 'In progress', 'Done'] as const;
export const relativeDates = ['Today', 'Yesterday', 'This week'] as const;
const month =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const dateNumber = '\\d{1,2}(?:st|nd|rd|th)?';
export const calendarDate = new RegExp(
  '\\b(?:' +
    dateNumber +
    '\\s+(?:of\\s+)?' +
    month +
    '|' +
    month +
    '\\.?\\s+' +
    dateNumber +
    '|\\d{1,4}[-/]\\d{1,2}[-/]\\d{1,4}|(?!24/7\\b)(?:0?[1-9]|[12]\\d|3[01])/(?:0?[1-9]|1[0-2]))\\b',
  'i',
);
export type FlowScreen =
  | { items: { source: string; detail: string }[] }
  | { headline: string; services: string[]; enquiry: string; preference: string }
  | { task: string; steps: { label: string; choice: string }[] }
  | { offer: string; area: string; enquiry: string }
  | { offer: string; headline: string; reference?: string; message: string }
  | { tasks: string[] }
  | {
      updates: {
        source: string;
        task: string;
        owner: string;
        date: (typeof relativeDates)[number];
      }[];
    };
export interface ShotEdit {
  in: number;
  gain: number;
  frames?: number;
  starts?: number[];
  last?: number;
}
export interface FlowMessage {
  sender: 'customer' | 'assistant';
  time: string;
  text: string;
  attachments?: { kind: 'pdf' | 'photo'; label: string }[];
}
export interface FlowDemo {
  day: string;
  plainFact?: string;
  nextDay: string;
  nextTime?: string;
  channel: string;
  staffRole: string;
  siteLine?: string;
  chat: FlowMessage[];
  screen?: FlowScreen;
  title: string;
  rows: {
    icon: 'pending' | 'pdf' | 'photo' | 'car' | 'detail';
    label: string;
    value: string;
    note: string;
  }[];
}
export interface FlowCheck {
  engine?: 'agy' | 'codex';
  verdict: 'pass' | 'draft';
  problems: { where: string; why: string; quote?: string }[];
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
}
export interface FlowScript {
  // Earlier kits predate source review. Never include these in FlowAssembly.
  review?: {
    writerEngine?: 'agy' | 'codex';
    draftOnly: boolean;
    submissionTime?: string;
    check?: FlowCheck;
    basis: string;
    illustrative: string;
    evidence: { key: string; quote: string; source_id: number; url: string; uses: string[] }[];
  };
  service: string;
  story_type: StoryType;
  company: string;
  story: string;
  demo: FlowDemo;
  next: string;
  shots: Record<ShotId, { captions: string[]; prompt?: string }>;
}
export interface FlowKit extends FlowScript {
  revision: number;
  edits: Partial<Record<ShotId, ShotEdit>>;
  state: 'DRAFT' | 'ASSEMBLING' | 'READY' | 'FAILED';
  shared: boolean;
  error: string;
}
export interface FlowAssembly {
  story_type: StoryType;
  company: string;
  logo?: string;
  logoLight?: boolean;
  demo: FlowDemo;
  next: string;
  takes: (ShotEdit & { id: ShotId; captions: string[]; format: string; data: string })[];
}
export interface FlowResponse {
  remaining?: import('./flow-usage').FlowRemaining;
  services: { name: string; description: string; fit: string; reason: string }[];
  canMake: boolean;
  kit: FlowKit | null;
  url?: string;
}
export const flowName = /^flow-[a-f0-9]{32}\.(mp4|wav|mp3)$/;
