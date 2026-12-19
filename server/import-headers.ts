// Keep the upgrade of stored list labels in step with file imports.
export const addressAliases = ['address', 'company_address', 'street_address'];

export const normalizeHeader = (header: string) =>
  header
    .replace(/^﻿/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
