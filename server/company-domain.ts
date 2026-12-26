import { isIP } from 'node:net';

// Hosting suffixes separate tenants. Include the site builders recognized in website-details.
const sharedSuffixes = new Set([
  'github.io',
  'gitlab.io',
  'pages.dev',
  'workers.dev',
  'vercel.app',
  'netlify.app',
  'azurewebsites.net',
  'appspot.com',
  'web.app',
  'firebaseapp.com',
  'herokuapp.com',
  'onrender.com',
  'cloudfront.net',
  'amazonaws.com',
  'surge.sh',
  'notion.site',
  'odoo.com',
  'wixsite.com',
  'wordpress.com',
  'blogspot.com',
  'myshopify.com',
  'weebly.com',
  'squarespace.com',
  'webflow.io',
  'business.site',
  'sites.google.com',
]);

/** Common two-part country suffixes, shared with email-derived import names. */
export function companyDomain(host: string) {
  const labels = host.split('.');
  for (const size of [3, 2]) {
    if (labels.length > size && sharedSuffixes.has(labels.slice(-size).join('.')))
      return labels.slice(-size - 1).join('.');
  }
  const countrySuffix =
    labels.length > 2 &&
    labels.at(-1)?.length === 2 &&
    /^(ac|co|com|edu|gov|net|org)$/.test(labels.at(-2) ?? '');
  return labels.slice(countrySuffix ? -3 : -2).join('.');
}

export function sameCompanyDomain(a: string, b: string) {
  a = a.replace(/^www\./, '');
  b = b.replace(/^www\./, '');
  if (a === b) return true;
  if (isIP(a) || isIP(b)) return false;
  const [parent, child] = a.length < b.length ? [a, b] : [b, a];
  return (
    child.endsWith('.' + parent) &&
    !sharedSuffixes.has(parent) &&
    companyDomain(parent) === companyDomain(child)
  );
}
