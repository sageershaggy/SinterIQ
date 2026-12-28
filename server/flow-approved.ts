export const insurerInstruction =
  'Ask your insurer to confirm Active Auto for your claim before the car is moved.';
export const insurerCheck = 'Check garage eligibility with the insurer';
export const claimPage = (company: string, url: string) =>
  /^Active Auto(?: Workshop)?$/i.test(company) &&
  /^https:\/\/(?:www\.)?activeauto\.me\/services\/insurance-claim-repairs\/?$/.test(url);

// Owner-approved edit of a specific sentence. Never shorten other risk copy.
export const claimSource =
  'Insurance accident repair gets slow when documents, assessor timing, and repair scope are unclear.';
export function approvedSiteLine(company: string, url: string, quote: string) {
  return claimPage(company, url) &&
    (quote === claimSource ||
      quote ===
        'The 5 steps after an accident Insurance Claim Intake Start the Claim Without Chasing Everyone ' +
          claimSource)
    ? 'Unclear documents can slow a claim.'
    : '';
}
