export const shotIds = ['s1', 's3', 's4', 's5'] as const;
export type ShotId = (typeof shotIds)[number];
export const isFlow = (id: ShotId) => id === 's1' || id === 's4';
export const uploadLimit = 50_000_000;
export const assemblyFailure =
  'The video could not be assembled. Try again; if it fails again, tell the Manager.';
export class FlowValidationError extends Error {}
export interface ShotEdit {
  in: number;
  gain: number;
  frames?: number;
  starts?: number[];
  last?: number;
}
export interface FlowScript {
  company: string;
  story: string;
  ask: string;
  sample: string;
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
  company: string;
  ask: string;
  sample: string;
  next: string;
  takes: (ShotEdit & { id: ShotId; captions: string[]; format: string; data: string })[];
}
export interface FlowResponse {
  canMake: boolean;
  kit: FlowKit | null;
  url?: string;
}
export const flowName = /^flow-[a-f0-9]{32}\.(mp4|wav|mp3)$/;
