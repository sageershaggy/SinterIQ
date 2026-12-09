export interface ApolloIndexSource {
  source_file: string;
  contacts: number;
  companies: number;
  uploaded_at: string;
}

export interface ApolloIndexStats {
  total_contacts: number;
  total_companies: number;
  sources: ApolloIndexSource[];
}

export interface ApolloIndexUploadResult extends ApolloIndexStats {
  rows_read: number;
  contacts_added: number;
  rows_skipped: number;
}

export interface ApolloMatchResult {
  leads_checked: number;
  leads_enriched: number;
  contacts_added: number;
}
