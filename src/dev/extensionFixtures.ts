import type { CapturedPost, ExtensionUsageRow } from '../../shared/extension-capture';

const mode = new URLSearchParams(location.search).get('chrome-extension');
const installed = mode === 'installed' || mode === 'capture';
const capture: CapturedPost = {
  url: 'https://example.org/jobs/automation-specialist',
  title: 'Automation specialist at Cedars Logistics',
  text: 'Cedars Logistics is looking for help connecting order intake with its warehouse system.',
};

const usage: ExtensionUsageRow[] = [
  {
    account_id: 1,
    name: 'Workspace Administrator',
    project_id: 2,
    project_name: 'Innovista Research',
    saved: 4,
    duplicate: 1,
    refused: 0,
    accepted: 2,
    qualified: 1,
  },
];

export const extensionRoutes: Array<[RegExp, (route: string) => unknown]> = [
  [/^\/account\/extension$/, () => ({ store_url: '', download_url: '' })],
  [
    /^\/admin\/extension\/usage\?/,
    (route) => ({
      rows: mode === 'empty-usage' || route.includes('days=7') ? [] : usage,
    }),
  ],
];

export function installExtensionFixture() {
  if (!mode) return;
  const chrome = (window as Window & { chrome?: Record<string, unknown> }).chrome ?? {};
  Object.defineProperty(window, 'chrome', {
    configurable: true,
    value: {
      ...chrome,
      runtime: {
        sendMessage: (
          _id: string,
          { type }: { type: string },
          reply: (response: object) => void,
        ) => {
          reply(
            type === 'innovista-capture'
              ? { post: mode === 'capture' ? capture : null }
              : { installed },
          );
        },
      },
    },
  });
}
