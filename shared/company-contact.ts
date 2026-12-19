export const companyContactFields = [
  'company_email',
  'company_phone',
  'company_linkedin',
  'address',
] as const;

export type CompanyContactField = (typeof companyContactFields)[number];
export type CompanyContact = Record<CompanyContactField, string>;
export type CompanyContactFlags = Record<`has_${CompanyContactField}`, boolean>;

export const companyContactLabels: Record<CompanyContactField, string> = {
  company_email: 'Company email',
  company_phone: 'Company phone',
  company_linkedin: 'Company LinkedIn',
  address: 'Address',
};
