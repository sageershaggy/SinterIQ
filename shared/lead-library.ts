export interface LibrarySummary {
  files: number;
  total_rows: number;
  services: { service: string; rows: number; countries: number }[];
  warnings: string[];
}

export interface LibrarySettings {
  contact_sites_per_hour: number;
  connected: boolean;
  service_account_email: string;
  drive_folder_id: string;
  connected_at: string | null;
  connected_by: string;
  last_refresh_at: string | null;
  last_error: string;
  summary: LibrarySummary;
}
