import { z } from 'zod';

const line = z
  .string()
  .trim()
  .max(120)
  .regex(/^[^\r\n]*$/);
const link = z
  .string()
  .trim()
  .max(300)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        /^https:\/\//i.test(value) &&
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        !/[\s<>"\\]/.test(value)
      );
    } catch {
      return false;
    }
  }, 'Use a complete HTTPS link without credentials.');

export const signatureSchema = z
  .object({
    name: line.min(1),
    title: line,
    company: line,
    phone: line.max(50).regex(/^[+0-9(). -]*$/),
    website: z.union([z.literal(''), link]),
    links: z.array(z.object({ label: line.min(1).max(50), url: link }).strict()).max(3),
    layout: z.enum(['side', 'stack']),
    logo: z
      .string()
      .max(273100)
      .regex(/^$|^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();
export type Signature = z.infer<typeof signatureSchema>;
export const blankSignature: Signature = {
  name: '',
  title: '',
  company: '',
  phone: '',
  website: '',
  links: [],
  layout: 'side',
  logo: '',
};

export function signatureText(design: Signature, first = false) {
  const identity = [design.name, design.title, design.company, design.phone].filter(Boolean);
  if (first)
    return identity.filter((line) => !/(?:https?:|www\.|\w+\.\w{2,})/i.test(line)).join('\n');
  return [...identity, design.website, ...design.links.map((l) => l.label + ' ' + l.url)]
    .filter(Boolean)
    .join('\n');
}

function escape(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Only fixed markup and styles, including while the designer contains incomplete input.
export function signatureHtml(d: Signature) {
  const anchor = (url: string, label: string) =>
    link.safeParse(url).success
      ? '<a style="color:inherit;text-decoration:underline" href="' +
        escape(url) +
        '">' +
        escape(label) +
        '</a>'
      : escape(label);
  const logo =
    d.logo && signatureSchema.shape.logo.safeParse(d.logo).success
      ? '<img width="80" style="display:block;width:80px;height:auto;border:0" src="' +
        escape(d.logo) +
        '" alt="' +
        escape(d.company || d.name) +
        ' logo">'
      : '';
  const info = [
    '<strong style="font-size:16px">' + escape(d.name) + '</strong>',
    [d.title, d.company].filter(Boolean).map(escape).join(' \u00b7 '),
    escape(d.phone),
    anchor(d.website, d.website),
    d.links.map((item) => anchor(item.url, item.label)).join(' &nbsp;&middot;&nbsp; '),
  ]
    .filter(Boolean)
    .join('<br>');
  const side = d.layout === 'side';
  return (
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="font:14px/1.55 Arial,sans-serif;color:inherit;margin-top:16px"><tr>' +
    (logo
      ? '<td valign="top" style="padding:0 14px 8px 0">' +
        logo +
        '</td>' +
        (side ? '' : '</tr><tr>')
      : '') +
    '<td style="' +
    (side
      ? 'border-left:3px solid #488c82;padding-left:14px'
      : 'border-top:2px solid #488c82;padding-top:8px') +
    '">' +
    info +
    '</td></tr></table>'
  );
}
