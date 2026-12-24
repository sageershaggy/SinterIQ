/**
 * What each merge field puts in an email and where IMT reads it. Shown beside the field when a
 * person picks one. `worded` fields hold a phrase or sentence, which rarely fits the words around
 * it, so an email that uses one is filled in and corrected before it can be sent.
 */
interface MergeFieldInfo {
  label: string;
  from: string;
  worded?: true;
  /** Holds an internal note or phrase that rarely fits a sentence without rewriting. */
  rewrite?: true;
}
export const mergeFieldInfo: Record<string, MergeFieldInfo> = {
  greeting: {
    label: 'Greeting with their name',
    from: 'The person you are emailing. It says only Hello when there is no name',
  },
  company: { label: 'Company name', from: 'The company record' },
  company_short: {
    label: 'Company name without LLC, Ltd or FZCO',
    from: 'The company record',
  },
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
    rewrite: true,
  },
  signal_source: {
    label: 'Where the signal was found',
    from: 'The newest accepted signal for this company',
    worded: true,
    rewrite: true,
  },
  signal_date: {
    label: 'Date of the signal',
    from: 'The newest accepted signal for this company',
    worded: true,
    rewrite: true,
  },
  signal_quote: {
    label: 'Words quoted from the signal',
    from: 'The newest accepted signal for this company',
    worded: true,
    rewrite: true,
  },
  why_qualified: {
    label: 'Why this company is a good fit',
    from: 'The latest AI qualification. It was written for your team, so read it before sending',
    worded: true,
    rewrite: true,
  },
  best_service: {
    label: 'The service that fits best',
    from: 'The latest AI qualification',
    worded: true,
    rewrite: true,
  },
  service_reason: {
    label: 'Why that service fits them',
    from: 'The latest AI qualification. It was written for your team, so read it before sending',
    worded: true,
    rewrite: true,
  },
  opportunity: {
    label: 'What we could improve for them',
    from: 'The latest AI qualification. It was written for your team, so read it before sending',
    worded: true,
    rewrite: true,
  },
  site_health_issue: {
    label: 'First problem found on their home page',
    from: 'IMT’s check of their home page during AI qualification. Open their website to confirm it',
    worded: true,
    rewrite: true,
  },
  meeting_line: {
    label: 'How we can meet, by their country',
    from: 'The meeting lines in your company video sender details',
  },
  booking_link: { label: 'Your booking link', from: 'Project mailbox settings' },
};
/** DNA questions are set per project, so their fields are named after the question's key. */
export const dnaField = (key: string) => 'dna_' + key.toLowerCase();
export const isDnaField = (field: string) => /^dna_[a-z0-9_]{1,36}$/.test(field);
export const isWorded = (field: string) =>
  isDnaField(field) || mergeFieldInfo[field]?.worded === true;
export const mustRewrite = (field: string) =>
  isDnaField(field) || mergeFieldInfo[field]?.rewrite === true;
/** What a field is and where its value comes from. `questions` names this project's DNA fields. */
export const describeField = (
  field: string,
  questions: Record<string, string> = {},
): MergeFieldInfo | undefined =>
  isDnaField(field)
    ? {
        label: 'DNA: ' + (questions[field] ?? field.slice(4).replace(/_/g, ' ')),
        from: 'The latest DNA check. It was written for your team, so AI rewords it before you send',
        worded: true,
        rewrite: true,
      }
    : mergeFieldInfo[field];
