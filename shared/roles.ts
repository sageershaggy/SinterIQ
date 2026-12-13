export const roles = ['admin', 'researcher', 'sales'] as const;
export type Role = (typeof roles)[number];

export const roleLabels: Record<Role, string> = {
  admin: 'Manager',
  researcher: 'BDA',
  sales: 'Sales',
};

export const roleHints: Record<Role, string> = {
  admin: 'Sees every project and person. Assigns, sets up mailboxes and brands.',
  researcher: 'Checks companies, chooses the brand and contacts them.',
  sales: 'Takes companies that replied, calls them and records the deal.',
};
