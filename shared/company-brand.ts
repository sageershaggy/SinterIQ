/** How a company presents itself on its own website. Read by server/company-brand.ts, without AI. */
export interface CompanyBrand {
  logo: {
    source_url: string;
    width: number;
    height: number;
    /** A white or very light logo, which needs a dark background to be seen. */
    light: boolean;
  } | null;
  /** Up to 5, '#rrggbb' in lower case, most characteristic first. */
  colours: string[];
  theme: 'light' | 'dark' | null;
  /** '' when unknown. */
  fonts: { heading: string; body: string };
}

/** What the app shows. The logo itself comes from GET .../dna/logo. */
export interface CompanyBrandView {
  logo: { width: number; height: number; light: boolean; version: string } | null;
  /** A person removed the logo that was found. */
  logo_removed: boolean;
  colours: string[];
  theme: CompanyBrand['theme'];
  fonts: CompanyBrand['fonts'];
  checked_at: string;
}
