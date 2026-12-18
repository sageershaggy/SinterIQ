import { TipButton } from './ui/InfoTip';
import { useEffect, useId, useMemo, useState, type CSSProperties } from 'react';
import { Archive, ArrowDown, ArrowUp, Plus, ShieldCheck, Tag, Trash2 } from 'lucide-react';
import { defaultBrandColour, type Brand } from '../shared/brands';
import {
  emptyVoiceKit,
  MAX_BANNED_PHRASES,
  MAX_PROOF_POINTS,
  MAX_TONE_RULES,
  type BrandVoiceKit,
} from '../shared/brand-voice';
import type { Project } from '../shared/types';
import { api, json } from './api';
import { ActionWithTip, Alert, PageHelp, Spinner } from './ui';
import './BrandPanel.css';
import './BrandSettings.css';

export function BrandSettings({
  projects,
  notify,
}: {
  projects: Project[];
  notify: (text: string) => void;
}) {
  const [brands, setBrands] = useState<Brand[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string>('');
  const [nameDrafts, setNameDrafts] = useState<Record<number, string>>({});
  const [serviceDrafts, setServiceDrafts] = useState<Record<number, string>>({});
  const [voiceDrafts, setVoiceDrafts] = useState<Record<number, BrandVoiceKit>>({});
  const [bannedInput, setBannedInput] = useState<Record<number, string>>({});
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newColour, setNewColour] = useState(defaultBrandColour);
  const datalistPrefix = useId();

  const publishedCategories = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const project of projects) {
      for (const cat of project.rubric?.categories ?? []) {
        const clean = cat.name.trim();
        const key = clean.toLowerCase();
        if (clean && !seen.has(key)) {
          seen.add(key);
          list.push(clean);
        }
      }
    }
    return list;
  }, [projects]);

  async function load() {
    setLoading(true);
    try {
      const data = await api<Brand[]>('/brands?archived=1');
      setBrands(data);
      setNameDrafts(Object.fromEntries(data.map((b) => [b.id, b.name])));
      setVoiceDrafts(
        Object.fromEntries(data.map((b) => [b.id, b.voice_kit ?? emptyVoiceKit()])),
      );
      setError('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const activeBrands = useMemo(
    () =>
      brands
        .filter((b) => !b.archived_at)
        .slice()
        .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id),
    [brands],
  );
  const archivedBrands = useMemo(() => brands.filter((b) => Boolean(b.archived_at)), [brands]);

  async function updateBrand(
    brand: Brand,
    patch: { name?: string; services?: string[]; colour?: string },
    successMessage?: string,
  ) {
    setBusy('update-' + brand.id);
    setError('');
    try {
      const updated = await api<Brand>('/brands/' + brand.id, {
        method: 'PUT',
        body: json({
          name: patch.name ?? brand.name,
          services: patch.services ?? brand.services,
          colour: patch.colour ?? brand.colour,
        }),
      });
      setBrands((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setNameDrafts((current) => ({ ...current, [updated.id]: updated.name }));
      if (successMessage) notify(successMessage);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function saveName(brand: Brand) {
    const trimmed = (nameDrafts[brand.id] ?? '').trim();
    if (!trimmed) {
      notify('Write the brand name first');
      return;
    }
    await updateBrand(brand, { name: trimmed }, 'Brand name saved');
  }

  async function addService(brand: Brand) {
    const trimmed = (serviceDrafts[brand.id] ?? '').trim();
    if (!trimmed) return;
    if (brand.services.some((s) => s.toLowerCase() === trimmed.toLowerCase())) {
      setServiceDrafts((current) => ({ ...current, [brand.id]: '' }));
      return;
    }
    await updateBrand(brand, { services: [...brand.services, trimmed] });
    setServiceDrafts((current) => ({ ...current, [brand.id]: '' }));
  }

  async function removeService(brand: Brand, service: string) {
    await updateBrand(brand, {
      services: brand.services.filter((s) => s !== service),
    });
  }

  function getVoiceDraft(brand: Brand): BrandVoiceKit {
    return voiceDrafts[brand.id] ?? brand.voice_kit ?? emptyVoiceKit();
  }

  function updateVoiceDraft(brand: Brand, next: BrandVoiceKit) {
    setVoiceDrafts((current) => ({ ...current, [brand.id]: next }));
  }

  async function saveVoiceKit(brand: Brand) {
    const draft = getVoiceDraft(brand);
    const cleaned: BrandVoiceKit = {
      tone_rules: draft.tone_rules.map((r) => r.trim()).filter(Boolean),
      proof_points: draft.proof_points
        .map((p) => ({ claim: p.claim.trim(), source_note: p.source_note.trim() }))
        .filter((p) => p.claim || p.source_note),
      banned_phrases: draft.banned_phrases.map((p) => p.trim()).filter(Boolean),
    };
    setBusy('voice-' + brand.id);
    setError('');
    try {
      const saved = await api<BrandVoiceKit>('/brands/' + brand.id + '/voice-kit', {
        method: 'PUT',
        body: json(cleaned),
      });
      setBrands((current) =>
        current.map((item) => (item.id === brand.id ? { ...item, voice_kit: saved } : item)),
      );
      setVoiceDrafts((current) => ({ ...current, [brand.id]: saved }));
      notify('Voice and proof kit saved for ' + brand.name);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function moveBrand(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= activeBrands.length) return;
    const ids = activeBrands.map((b) => b.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    setBusy('reorder');
    setError('');
    try {
      const reordered = await api<Brand[]>('/brands/reorder', {
        method: 'POST',
        body: json({ ids }),
      });
      setBrands([...reordered, ...archivedBrands]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function archiveBrand(brand: Brand) {
    setBusy('archive-' + brand.id);
    setError('');
    try {
      const archived = await api<Brand>('/brands/' + brand.id + '/archive', {
        method: 'POST',
      });
      setBrands((current) => current.map((item) => (item.id === archived.id ? archived : item)));
      notify('Brand archived: ' + archived.name);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function createBrand(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      notify('Write the brand name first');
      return;
    }
    setBusy('create');
    setError('');
    try {
      const created = await api<Brand>('/brands', {
        method: 'POST',
        body: json({ name: trimmed, services: [], colour: newColour }),
      });
      setBrands((current) => [...current, created]);
      setNameDrafts((current) => ({ ...current, [created.id]: created.name }));
      setNewName('');
      setNewColour(defaultBrandColour);
      setAdding(false);
      notify('Brand added: ' + created.name);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="panel" aria-label="Brands">
      <div className="section-title">
        <h2>
          <Tag size={20} />
          Brands
        </h2>
      </div>
      <p className="muted">
        One company can be contacted by either brand. The check compares both and suggests one.
      </p>
      <PageHelp id="settings:brands" role="admin" compact />
      {error && <Alert>{error}</Alert>}
      {loading ? (
        <Spinner text="Loading brands…" />
      ) : (
        <>
          <div className="brand-settings-list">
            {activeBrands.map((brand, index) => {
              const suggestions = publishedCategories.filter(
                (cat) => !brand.services.some((s) => s.toLowerCase() === cat.toLowerCase()),
              );
              const listId = `${datalistPrefix}-svc-${brand.id}`;
              return (
                <div className="brand-card" key={brand.id}>
                  <div className="brand-card-top">
                    <span
                      className="brand-chip"
                      style={{ '--brand-colour': brand.colour } as CSSProperties}
                    >
                      <span className="brand-chip-dot" aria-hidden="true" />
                      {brand.name}
                    </span>
                    <div className="brand-card-order">
                      <button
                        type="button"
                        className="icon-button"
                        disabled={!!busy || index === 0}
                        aria-label={'Move ' + brand.name + ' up'}
                        title="Move up"
                        onClick={() => void moveBrand(index, -1)}
                      >
                        <ArrowUp size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        disabled={!!busy || index === activeBrands.length - 1}
                        aria-label={'Move ' + brand.name + ' down'}
                        title="Move down"
                        onClick={() => void moveBrand(index, 1)}
                      >
                        <ArrowDown size={15} />
                      </button>
                    </div>
                  </div>

                  <div className="brand-name-row">
                    <label>
                      Brand name
                      <input
                        value={nameDrafts[brand.id] ?? brand.name}
                        maxLength={80}
                        disabled={!!busy}
                        onChange={(e) =>
                          setNameDrafts((current) => ({ ...current, [brand.id]: e.target.value }))
                        }
                      />
                    </label>
                    <ActionWithTip id="settings.brand_save">
                      <button
                        type="button"
                        className="button secondary small"
                        disabled={!!busy}
                        onClick={() => void saveName(brand)}
                      >
                        Save name
                      </button>
                    </ActionWithTip>
                  </div>

                  <div className="brand-field-group">
                    <span className="brand-field-label">Services</span>
                    <div className="brand-service-chips">
                      {brand.services.length === 0 && (
                        <span className="muted">No services listed yet.</span>
                      )}
                      {brand.services.map((service) => (
                        <span className="brand-service-chip" key={service}>
                          {service}
                          <TipButton
                            tip="Remove this service from the list."
                            type="button"
                            disabled={!!busy}
                            aria-label={'Remove ' + service}
                            onClick={() => void removeService(brand, service)}
                          >
                            ×
                          </TipButton>
                        </span>
                      ))}
                    </div>
                    {brand.services.length < 12 && (
                      <form
                        className="brand-add-service"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void addService(brand);
                        }}
                      >
                        <input
                          value={serviceDrafts[brand.id] ?? ''}
                          maxLength={80}
                          list={suggestions.length ? listId : undefined}
                          placeholder="Add a service"
                          aria-label={'Add a service to ' + brand.name}
                          disabled={!!busy}
                          onChange={(e) =>
                            setServiceDrafts((current) => ({
                              ...current,
                              [brand.id]: e.target.value,
                            }))
                          }
                        />
                        {suggestions.length > 0 && (
                          <datalist id={listId}>
                            {suggestions.map((cat) => (
                              <option key={cat} value={cat} />
                            ))}
                          </datalist>
                        )}
                        <TipButton
                          tip="Add another service for this brand."
                          type="submit"
                          className="button secondary small"
                          disabled={!!busy || !(serviceDrafts[brand.id] ?? '').trim()}
                        >
                          Add a service
                        </TipButton>
                      </form>
                    )}
                  </div>

                  {(() => {
                    const kit = getVoiceDraft(brand);
                    const bannedDraft = bannedInput[brand.id] ?? '';
                    const kitSummary =
                      kit.tone_rules.length + kit.proof_points.length + kit.banned_phrases.length;
                    return (
                      <details className="brand-voice-details">
                        <summary>
                          <ShieldCheck size={14} />
                          Voice and proof kit
                          <span className="muted">
                            {kitSummary > 0
                              ? `(${kit.tone_rules.length} tone, ${kit.proof_points.length} proof, ${kit.banned_phrases.length} banned)`
                              : '(not set yet)'}
                          </span>
                        </summary>
                        <div className="brand-voice-body">
                          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                            Used by every AI email, sequence, and reply draft. Banned phrases are
                            stripped automatically and unverified numbers are flagged for review.
                          </p>

                          <div className="brand-field-group">
                            <span className="brand-field-label">
                              Tone rules ({kit.tone_rules.length}/{MAX_TONE_RULES})
                            </span>
                            {kit.tone_rules.map((rule, rIdx) => (
                              <div className="brand-voice-row" key={rIdx}>
                                <input
                                  aria-label={`Tone rule ${rIdx + 1}`}
                                  value={rule}
                                  maxLength={200}
                                  placeholder="e.g. Plain, direct English; max 3 short paragraphs"
                                  disabled={!!busy}
                                  onChange={(e) => {
                                    const nextRules = kit.tone_rules.slice();
                                    nextRules[rIdx] = e.target.value;
                                    updateVoiceDraft(brand, { ...kit, tone_rules: nextRules });
                                  }}
                                />
                                <button
                                  type="button"
                                  className="icon-button"
                                  disabled={!!busy}
                                  aria-label="Remove tone rule"
                                  onClick={() =>
                                    updateVoiceDraft(brand, {
                                      ...kit,
                                      tone_rules: kit.tone_rules.filter((_, i) => i !== rIdx),
                                    })
                                  }
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            ))}
                            {kit.tone_rules.length < MAX_TONE_RULES && (
                              <TipButton
                                tip="Add guidance for how this brand should sound."
                                type="button"
                                className="text-button"
                                disabled={!!busy}
                                onClick={() =>
                                  updateVoiceDraft(brand, {
                                    ...kit,
                                    tone_rules: [...kit.tone_rules, ''],
                                  })
                                }
                              >
                                <Plus size={13} /> Add tone rule
                              </TipButton>
                            )}
                          </div>

                          <div className="brand-field-group">
                            <span className="brand-field-label">
                              Approved proof points ({kit.proof_points.length}/{MAX_PROOF_POINTS})
                            </span>
                            {kit.proof_points.map((pt, pIdx) => (
                              <div className="brand-proof-row" key={pIdx}>
                                <input
                                  aria-label={`Approved claim ${pIdx + 1}`}
                                  value={pt.claim}
                                  maxLength={300}
                                  placeholder="Approved claim (e.g. Cut quote turnaround by 30%)"
                                  disabled={!!busy}
                                  onChange={(e) => {
                                    const nextPoints = kit.proof_points.slice();
                                    nextPoints[pIdx] = { ...pt, claim: e.target.value };
                                    updateVoiceDraft(brand, { ...kit, proof_points: nextPoints });
                                  }}
                                />
                                <input
                                  aria-label={`Proof point ${pIdx + 1} source note`}
                                  value={pt.source_note}
                                  maxLength={200}
                                  placeholder="Source note (required, e.g. 2026 client log)"
                                  disabled={!!busy}
                                  onChange={(e) => {
                                    const nextPoints = kit.proof_points.slice();
                                    nextPoints[pIdx] = { ...pt, source_note: e.target.value };
                                    updateVoiceDraft(brand, { ...kit, proof_points: nextPoints });
                                  }}
                                />
                                <button
                                  type="button"
                                  className="icon-button"
                                  disabled={!!busy}
                                  aria-label="Remove proof point"
                                  onClick={() =>
                                    updateVoiceDraft(brand, {
                                      ...kit,
                                      proof_points: kit.proof_points.filter((_, i) => i !== pIdx),
                                    })
                                  }
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            ))}
                            {kit.proof_points.length < MAX_PROOF_POINTS && (
                              <TipButton
                                tip="Add a claim the brand can support."
                                type="button"
                                className="text-button"
                                disabled={!!busy}
                                onClick={() =>
                                  updateVoiceDraft(brand, {
                                    ...kit,
                                    proof_points: [
                                      ...kit.proof_points,
                                      { claim: '', source_note: '' },
                                    ],
                                  })
                                }
                              >
                                <Plus size={13} /> Add proof point
                              </TipButton>
                            )}
                          </div>

                          <div className="brand-field-group">
                            <span className="brand-field-label">
                              Banned phrases ({kit.banned_phrases.length}/{MAX_BANNED_PHRASES})
                            </span>
                            <div className="brand-service-chips">
                              {kit.banned_phrases.length === 0 && (
                                <span className="muted">No banned phrases yet.</span>
                              )}
                              {kit.banned_phrases.map((phrase) => (
                                <span className="brand-service-chip" key={phrase}>
                                  {phrase}
                                  <TipButton
                                    tip="Remove this phrase from the list."
                                    type="button"
                                    disabled={!!busy}
                                    aria-label={'Remove ' + phrase}
                                    onClick={() =>
                                      updateVoiceDraft(brand, {
                                        ...kit,
                                        banned_phrases: kit.banned_phrases.filter(
                                          (p) => p !== phrase,
                                        ),
                                      })
                                    }
                                  >
                                    ×
                                  </TipButton>
                                </span>
                              ))}
                            </div>
                            {kit.banned_phrases.length < MAX_BANNED_PHRASES && (
                              <div className="brand-add-service">
                                <input
                                  aria-label="Banned phrase to add"
                                  value={bannedDraft}
                                  maxLength={100}
                                  placeholder="Add phrase to ban (e.g. synergy, game-changing)"
                                  disabled={!!busy}
                                  onChange={(e) =>
                                    setBannedInput((cur) => ({
                                      ...cur,
                                      [brand.id]: e.target.value,
                                    }))
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      const clean = bannedDraft.trim();
                                      if (!clean) return;
                                      if (
                                        !kit.banned_phrases.some(
                                          (p) => p.toLowerCase() === clean.toLowerCase(),
                                        )
                                      ) {
                                        updateVoiceDraft(brand, {
                                          ...kit,
                                          banned_phrases: [...kit.banned_phrases, clean],
                                        });
                                      }
                                      setBannedInput((cur) => ({ ...cur, [brand.id]: '' }));
                                    }
                                  }}
                                />
                                <TipButton
                                  tip="Add wording to avoid in drafts."
                                  type="button"
                                  className="button secondary small"
                                  disabled={!!busy || !bannedDraft.trim()}
                                  onClick={() => {
                                    const clean = bannedDraft.trim();
                                    if (!clean) return;
                                    if (
                                      !kit.banned_phrases.some(
                                        (p) => p.toLowerCase() === clean.toLowerCase(),
                                      )
                                    ) {
                                      updateVoiceDraft(brand, {
                                        ...kit,
                                        banned_phrases: [...kit.banned_phrases, clean],
                                      });
                                    }
                                    setBannedInput((cur) => ({ ...cur, [brand.id]: '' }));
                                  }}
                                >
                                  Add phrase
                                </TipButton>
                              </div>
                            )}
                          </div>

                          <div className="form-actions">
                            <ActionWithTip id="settings.brand_save">
                              <button
                                type="button"
                                className="button primary small"
                                disabled={!!busy}
                                onClick={() => void saveVoiceKit(brand)}
                              >
                                {busy === 'voice-' + brand.id ? 'Saving…' : 'Save voice kit'}
                              </button>
                            </ActionWithTip>
                          </div>
                        </div>
                      </details>
                    );
                  })()}

                  <div className="brand-card-footer">
                    <label className="brand-colour-picker">
                      Colour
                      <input
                        type="color"
                        value={brand.colour}
                        disabled={!!busy}
                        onChange={(e) => void updateBrand(brand, { colour: e.target.value })}
                      />
                      <span className="brand-colour-code">{brand.colour}</span>
                    </label>
                    <ActionWithTip id="settings.brand_archive">
                      <button
                        type="button"
                        className="text-button danger"
                        disabled={!!busy || activeBrands.length <= 1}
                        title={
                          activeBrands.length <= 1 ? 'Keep at least one brand.' : 'Archive brand'
                        }
                        onClick={() => void archiveBrand(brand)}
                      >
                        <Archive size={14} />
                        Archive brand
                      </button>
                    </ActionWithTip>
                  </div>
                </div>
              );
            })}
          </div>

          {adding ? (
            <form className="brand-add-form" onSubmit={(e) => void createBrand(e)}>
              <div className="brand-name-row">
                <label>
                  Brand name
                  <input
                    value={newName}
                    maxLength={80}
                    placeholder="New brand name"
                    disabled={!!busy}
                    onChange={(e) => setNewName(e.target.value)}
                  />
                </label>
                <label className="brand-colour-picker">
                  Colour
                  <input
                    type="color"
                    value={newColour}
                    disabled={!!busy}
                    onChange={(e) => setNewColour(e.target.value)}
                  />
                </label>
              </div>
              <div className="form-actions">
                <ActionWithTip id="settings.brand_add">
                  <button type="submit" className="button primary small" disabled={!!busy}>
                    <Plus size={14} />
                    Add a brand
                  </button>
                </ActionWithTip>
                <button
                  type="button"
                  className="button secondary small"
                  disabled={!!busy}
                  onClick={() => {
                    setAdding(false);
                    setNewName('');
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <div className="form-actions" style={{ marginTop: 14 }}>
              <ActionWithTip id="settings.brand_add">
                <button
                  type="button"
                  className="button secondary"
                  disabled={!!busy}
                  onClick={() => setAdding(true)}
                >
                  <Plus size={15} />
                  Add a brand
                </button>
              </ActionWithTip>
            </div>
          )}

          {archivedBrands.length > 0 && (
            <details className="brand-archived-details">
              <summary>Archived brands ({archivedBrands.length})</summary>
              <div className="brand-archived-list">
                {archivedBrands.map((brand) => (
                  <span
                    key={brand.id}
                    className="brand-chip"
                    style={{ '--brand-colour': brand.colour } as CSSProperties}
                  >
                    <span className="brand-chip-dot" aria-hidden="true" />
                    {brand.name}
                  </span>
                ))}
              </div>
            </details>
          )}
        </>
      )}
    </section>
  );
}
