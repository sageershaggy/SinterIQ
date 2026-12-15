// The web app's build defines __IMT_EXTENSION_ID__ (vite.config.ts) from the
// extension variant it pairs with; elsewhere the default extension's ID applies.
declare const __IMT_EXTENSION_ID__: string | undefined;
export const defaultChromeExtensionId = 'okajealmcibnklnbkeagoichjbfiadmh';
export const chromeExtensionId =
  typeof __IMT_EXTENSION_ID__ === 'string' ? __IMT_EXTENSION_ID__ : defaultChromeExtensionId;
export const captureHash = '#capture-signal';

export interface CapturedPost {
  url: string;
  title: string;
  text: string;
}

export interface ExtensionUsageRow {
  account_id: number;
  name: string;
  project_id: number | null;
  project_name: string | null;
  saved: number;
  duplicate: number;
  refused: number;
  accepted: number;
  qualified: number;
}

export function isCapturedPost(value: unknown): value is CapturedPost {
  if (!value || typeof value !== 'object') return false;
  const { url, title, text } = value as Partial<CapturedPost>;
  if (
    typeof url !== 'string' ||
    url.length > 2000 ||
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 500 ||
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 20_000
  )
    return false;
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}
