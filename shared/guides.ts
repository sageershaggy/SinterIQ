export const SANDBOX_GUIDES_ORIGIN = 'https://imt.sb.zengineeringapp.com';

export function showTestingGuides(): boolean {
  return typeof window !== 'undefined' && window.location.origin === SANDBOX_GUIDES_ORIGIN;
}
