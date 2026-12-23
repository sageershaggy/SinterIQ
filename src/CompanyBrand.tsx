import type { CompanyBrandView } from '../shared/company-brand';
import { ActionWithTip } from './ui';

/** The company's own logo, colours and fonts, as read from its website. */
export function CompanyBrand({
  base,
  brand,
  onRemoveLogo,
  busy = false,
  readOnlyTip,
}: {
  base: string;
  brand: CompanyBrandView;
  onRemoveLogo?: () => void;
  busy?: boolean;
  /** Set while viewing as someone else: shows the button, but turned off. */
  readOnlyTip?: string;
}) {
  const { logo, colours, theme } = brand;
  const fonts = [...new Set([brand.fonts.heading, brand.fonts.body].filter(Boolean))];
  return (
    <section className="company-brand" aria-label="Their brand">
      <ActionWithTip id="company.brand_details">
        <h3 className="dna-card-title">Their brand</h3>
      </ActionWithTip>
      <div className="company-brand-body">
        {logo ? (
          <div className="company-brand-logo">
            <span className={'company-brand-plate' + (logo.light ? ' is-dark' : '')}>
              <img
                src={'/api' + base + '/dna/logo?v=' + logo.version}
                width={logo.width}
                height={logo.height}
                alt="Logo from their website"
              />
            </span>
            {onRemoveLogo && (
              <ActionWithTip id="company.logo_remove">
                <button
                  type="button"
                  className="text-button"
                  disabled={busy || Boolean(readOnlyTip)}
                  title={readOnlyTip}
                  onClick={onRemoveLogo}
                >
                  Not their logo
                </button>
              </ActionWithTip>
            )}
          </div>
        ) : (
          <p className="muted">
            {brand.logo_removed ? 'The logo was removed.' : 'No logo we can be sure of was found.'}
          </p>
        )}
        <dl className="company-brand-facts">
          {colours.length > 0 && (
            <div>
              <dt>Colours</dt>
              <dd>
                {colours.map((hex) => (
                  <span className="company-brand-colour" key={hex}>
                    <i style={{ background: hex }} aria-hidden="true" />
                    {hex}
                  </span>
                ))}
              </dd>
            </div>
          )}
          {fonts.length > 0 && (
            <div>
              <dt>{fonts.length > 1 ? 'Fonts' : 'Font'}</dt>
              <dd>{fonts.join(', ')}</dd>
            </div>
          )}
          {theme && (
            <div>
              <dt>Background</dt>
              <dd>{theme === 'dark' ? 'Dark' : 'Light'}</dd>
            </div>
          )}
        </dl>
      </div>
    </section>
  );
}
