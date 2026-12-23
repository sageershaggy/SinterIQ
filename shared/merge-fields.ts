/**
 * What each merge field puts in an email and where IMT reads it. Shown beside the field when a
 * person picks one. `worded` fields hold a phrase or sentence, which rarely fits the words around
 * it, so an email that uses one is filled in and its grammar checked before it can be sent.
 */
interface MergeFieldInfo {
  label: string;
  from: string;
  worded?: true;
}
export const mergeFieldInfo: Record<string, MergeFieldInfo> = {
  company: { label: 'Company name', from: 'The company record' },
  contact_name: { label: 'Contact’s full name', from: 'The person you are emailing' },
  contact_first_name: { label: 'Contact’s first name', from: 'The person you are emailing' },
  contact_role: { label: 'Contact’s job title', from: 'The person you are emailing' },
  contact_email: { label: 'Contact’s email', from: 'The person you are emailing' },
  city: { label: 'City', from: 'The company record', worded: true },
  country: { label: 'Country', from: 'The company record', worded: true },
  industry: { label: 'Industry', from: 'The company record', worded: true },
  website: { label: 'Website', from: 'The company record' },
  sender_name: { label: 'Your sender name', from: 'The mailbox that sends the email' },
  signal_title: {
    label: 'Latest signal, such as a job post',
    from: 'The newest accepted signal for this company',
    worded: true,
  },
  signal_source: {
    label: 'Where the signal was found',
    from: 'The newest accepted signal for this company',
    worded: true,
  },
  signal_date: {
    label: 'Date of the signal',
    from: 'The newest accepted signal for this company',
    worded: true,
  },
  signal_quote: {
    label: 'Words quoted from the signal',
    from: 'The newest accepted signal for this company',
    worded: true,
  },
  why_qualified: {
    label: 'Why this company is a good fit',
    from: 'The latest AI qualification. It was written for your team, so read it before sending',
    worded: true,
  },
  best_service: {
    label: 'The service that fits best',
    from: 'The latest AI qualification',
    worded: true,
  },
  site_health_issue: {
    label: 'First problem found on their home page',
    from: 'IMT’s check of their home page during AI qualification. Open their website to confirm it',
    worded: true,
  },
  booking_link: { label: 'Your booking link', from: 'Project mailbox settings' },
};
export const isWorded = (field: string) => mergeFieldInfo[field]?.worded === true;
