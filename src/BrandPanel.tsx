import { useEffect, useState, type CSSProperties } from 'react';
import { Check } from 'lucide-react';
import type { Brand, BrandSuggestionResponse } from '../shared/brands';
import { lockedStages } from '../shared/stages';
import type { Lead, User } from '../shared/types';
import { api, json } from './api';
import { ActionWithTip, Alert, Menu, MenuItem } from './ui';
import { useViewAs } from './ViewAs';
import './BrandPanel.css';

function isBeforeCheck(lead: Lead): boolean {
  if (lead.stage) return lockedStages.includes(lead.stage);
  return lead.latest_run_id === null;
}

/**
 * Compact brand chip for the lead list, company header, and composer:
 * - "Brand not chosen" before the check (unless already chosen/fixed)
 * - "Suggested: <brand>" after the check until chosen
 * - "<brand>" once chosen or fixed
 */
export function BrandChip({
  lead,
  brands,
  plain = false,
}: {
  lead: Lead;
  brands: readonly Brand[];
  plain?: boolean;
}) {
  const chosenOrFixed = lead.brand_id != null || Boolean(lead.brand_fixed_at);
  if (!chosenOrFixed && isBeforeCheck(lead)) {
    return <span className="brand-chip is-none">Brand not chosen</span>;
  }
  const brandId = lead.brand_id ?? lead.brand?.in_use ?? lead.brand?.suggested ?? null;
  const brand = brandId != null ? brands.find((b) => b.id === brandId) : undefined;
  if (!brand) {
    return <span className="brand-chip is-none">Brand not chosen</span>;
  }
  if (plain)
    return (
      <>
        {chosenOrFixed ? 'Brand ' : 'Suggested brand '}
        {brand.name}
      </>
    );
  return (
    <span
      className="brand-chip"
      title={brand.name}
      style={{ '--brand-colour': brand.colour } as CSSProperties}
    >
      <span className="brand-chip-dot" aria-hidden="true" />
      <span className="brand-name">{chosenOrFixed ? brand.name : 'Suggested: ' + brand.name}</span>
    </span>
  );
}

type BrandChoiceProps = {
  base: string;
  lead: Lead;
  brands: readonly Brand[];
  user: User;
  onSaved: (lead: Lead) => void;
  notify?: (text: string) => void;
  disabled?: boolean;
};

function mayChoose(lead: Lead, user: User) {
  return (
    !lead.archived_at &&
    !lead.brand_fixed_at &&
    (user.role === 'admin' || (user.role === 'researcher' && lead.assigned_to === user.id))
  );
}

export function BrandOptions({
  brands,
  lead,
  busy,
  choose,
}: {
  brands: readonly Brand[];
  lead: Lead;
  busy: boolean;
  choose: (brand: Brand) => void;
}) {
  return (
    <>
      {brands.map((brand) => {
        const score = lead.brand?.scores?.find((s) => s.brand_id === brand.id)?.score;
        return (
          <MenuItem key={brand.id} tip="company.brand_save">
            <button
              type="button"
              disabled={busy || brand.id === lead.brand_id}
              onClick={() => void choose(brand)}
            >
              <span
                className="brand-chip"
                style={{ '--brand-colour': brand.colour } as CSSProperties}
              >
                <span className="brand-chip-dot" aria-hidden="true" />
                {brand.name}
              </span>
              {score != null && <small>{score} / 100</small>}
              {brand.id === lead.brand?.suggested && <small>Suggested</small>}
              {brand.id === lead.brand_id && <small>In use</small>}
            </button>
          </MenuItem>
        );
      })}
    </>
  );
}

async function saveBrand(base: string, brand: Brand) {
  return api<Lead>(base + '/brand', {
    method: 'PUT',
    body: json({ brand_id: brand.id }),
  });
}

export function BrandChoice({
  base,
  lead,
  brands,
  user,
  onSaved,
  notify,
  disabled,
}: BrandChoiceProps) {
  const { readOnly } = useViewAs();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = brands
    .filter((b) => !b.archived_at)
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const chip = <BrandChip lead={lead} brands={brands} />;
  if (readOnly || disabled || lead.brand_fixed_at || lead.archived_at) return chip;
  if (!active.length)
    return (
      <>
        {lead.brand_id != null && chip}
        {user.role === 'admin' ? (
          <ActionWithTip id="company.brand_add">
            <a href="#settings?section=brands">Add a brand</a>
          </ActionWithTip>
        ) : (
          <span className="muted">Ask a Manager to add a brand</span>
        )}
      </>
    );
  if (!mayChoose(lead, user)) return chip;

  async function choose(brand: Brand) {
    setBusy(true);
    setError('');
    try {
      const updated = await saveBrand(base, brand);
      onSaved(updated);
      notify?.('Emails go out as ' + brand.name);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="brand-choice">
      <Menu
        tip="company.brand_choose"
        label={'Choose brand for ' + lead.name}
        trigger={chip}
        disabled={busy}
      >
        <BrandOptions brands={active} lead={lead} busy={busy} choose={choose} />
      </Menu>
      {error && <span role="alert">{error}</span>}
    </span>
  );
}

/**
 * Step 4 brand panel on the company page.
 * Shows server-computed match scores out of 100 and one-line reasons per brand from stage
 * Qualified onward; owning BDA or Manager may choose a brand until the first email fixes it.
 * Sales and non-owner BDAs see read-only.
 */
export function BrandPanel({
  base,
  lead,
  brands,
  user,
  onSaved,
  notify,
  disabled,
}: BrandChoiceProps) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [suggestion, setSuggestion] = useState<BrandSuggestionResponse | null>(null);

  const beforeCheck = isBeforeCheck(lead);

  useEffect(() => {
    if (beforeCheck) {
      setSuggestion(null);
      return;
    }
    let cancelled = false;
    api<BrandSuggestionResponse>(base + '/brand-suggestion')
      .then((data) => {
        if (!cancelled) setSuggestion(data);
      })
      .catch(() => {
        // Fall back quietly to lead.brand already loaded with the company record.
      });
    return () => {
      cancelled = true;
    };
  }, [
    base,
    beforeCheck,
    lead.id,
    lead.revision,
    lead.latest_run_id,
    lead.brand_id,
    lead.brand_fixed_at,
    lead.stale,
  ]);

  const fixed = Boolean(lead.brand_fixed_at || suggestion?.fixed);
  const canChoose = !disabled && !fixed && mayChoose(lead, user);

  const scores = suggestion?.brands ?? lead.brand?.scores ?? [];
  const suggestedId = suggestion?.suggested_brand_id ?? lead.brand?.suggested ?? null;
  const weak = suggestion?.weak ?? lead.brand?.weak ?? false;
  const chosenId = lead.brand_id ?? suggestion?.brand_id ?? null;
  const inUseId = chosenId ?? suggestedId;

  const activeBrands = brands
    .filter((b) => !b.archived_at)
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const assignedArchived =
    chosenId != null && !activeBrands.some((b) => b.id === chosenId)
      ? brands.find((b) => b.id === chosenId)
      : undefined;
  const rows = assignedArchived ? [assignedArchived, ...activeBrands] : activeBrands;

  async function chooseBrand(brand: Brand) {
    setBusy(brand.id);
    setError('');
    try {
      const updated = await saveBrand(base, brand);
      setSuggestion((current) => (current ? { ...current, brand_id: brand.id } : current));
      onSaved(updated);
      notify?.('Emails go out as ' + brand.name);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="brand-panel" aria-label="Brand">
      <div className="brand-panel-header">
        <h3>Brand</h3>
        <BrandChoice
          {...{ base, lead, brands, user, notify, onSaved }}
          disabled={disabled || fixed || busy !== null}
        />
        <span className="brand-panel-sub">Match out of 100</span>
      </div>
      {error && <Alert>{error}</Alert>}
      {beforeCheck ? (
        <p className="muted">The check shows how well each brand fits this company.</p>
      ) : (
        <>
          {weak && (
            <p className="brand-weak-note">
              <span className="brand-meta-chip is-weak">Weak match</span>
              <span>No clear match. Choose the brand you want to use.</span>
            </p>
          )}
          <div className="brand-rows">
            {rows.map((brand) => {
              const scoreEntry = scores.find((s) => s.brand_id === brand.id);
              const score = scoreEntry?.score ?? 'Not scored';
              const services = scoreEntry?.services ?? brand.services;
              const reason = scoreEntry?.reason ?? '';
              const isSuggested = brand.id === suggestedId;
              const isInUse = brand.id === inUseId;
              return (
                <div className="brand-row" key={brand.id}>
                  <div className="brand-row-head">
                    <span
                      className="brand-chip"
                      style={{ '--brand-colour': brand.colour } as CSSProperties}
                    >
                      <span className="brand-chip-dot" aria-hidden="true" />
                      {brand.name}
                    </span>
                  </div>
                  <b className="brand-row-score">{score}</b>
                  {services.length > 0 && (
                    <p className="brand-row-services">{services.join(' · ')}</p>
                  )}
                  {reason && <p className="brand-row-reason">{reason}</p>}
                  <div className="brand-row-actions">
                    {isSuggested && <span className="brand-meta-chip">Suggested</span>}
                    {isInUse ? (
                      <span className="brand-meta-chip is-active">
                        <Check size={12} />
                        In use
                      </span>
                    ) : canChoose && !brand.archived_at ? (
                      <ActionWithTip id="company.brand_save">
                        <button
                          type="button"
                          className="button secondary small"
                          disabled={readOnly || busy !== null}
                          title={readOnly ? readOnlyTip : undefined}
                          onClick={() => void chooseBrand(brand)}
                        >
                          Use this brand
                        </button>
                      </ActionWithTip>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
          {fixed && (
            <p className="muted brand-fixed-note">
              Brand is fixed after the first email, so replies stay in one thread.
            </p>
          )}
        </>
      )}
    </section>
  );
}
