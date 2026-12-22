import { useState } from 'react';
import { blankSignature, signatureHtml, signatureText, type Signature } from '../shared/signature';
import { InfoTip, TipButton } from './ui/InfoTip';
import { useViewAs } from './ViewAs';
import { api } from './api';

function Preview({ design, dark = false }: { design: Signature; dark?: boolean }) {
  return (
    <div
      style={{
        background: dark ? '#20252c' : 'white',
        color: dark ? '#ecf1f6' : '#24332f',
        border: '1px solid #889a9a',
        borderRadius: 8,
        padding: 16,
        overflowWrap: 'anywhere',
        overflow: 'auto',
      }}
    >
      <small>{dark ? 'Dark' : 'Light'} mail preview</small>
      <div dangerouslySetInnerHTML={{ __html: signatureHtml(design) }} />
    </div>
  );
}

export function SignatureDesigner({
  design,
  fromName,
  plain,
  onChange,
  onPlain,
}: {
  design: Signature | null;
  fromName: string;
  plain: string;
  onChange: (d: Signature | null) => void;
  onPlain: (s: string) => void;
}) {
  const { readOnly } = useViewAs();
  const [error, setError] = useState('');
  function change(patch: Partial<Signature>) {
    if (design) onChange({ ...design, ...patch });
  }
  return (
    <fieldset className="form-stack" disabled={readOnly}>
      <legend>
        Signature <InfoTip id="mailbox.signature" />
      </legend>
      <label>
        Style
        <select
          value={design?.layout ?? 'plain'}
          onChange={(e) => {
            const layout = e.target.value;
            onChange(
              layout === 'plain'
                ? null
                : {
                    ...(design ?? { ...blankSignature, name: fromName }),
                    layout: layout === 'side' ? 'side' : 'stack',
                  },
            );
          }}
        >
          <option value="plain">Plain text</option>
          <option value="side">Side by side</option>
          <option value="stack">Stacked</option>
        </select>
      </label>
      {!design ? (
        <label>
          Plain signature
          <textarea
            rows={3}
            value={plain}
            onChange={(e) => onPlain(e.target.value)}
            maxLength={1000}
            placeholder="Name, company, postal address, phone"
          />
          {plain.length > 1000 && (
            <small role="alert">Shorten the plain signature to 1,000 characters to save it.</small>
          )}
        </label>
      ) : (
        <>
          <div className="form-grid">
            {(['name', 'title', 'company', 'phone', 'website'] as const).map((key) => (
              <label key={key}>
                {
                  {
                    name: 'Name',
                    title: 'Job title',
                    company: 'Company',
                    phone: 'Phone (optional)',
                    website: 'Website',
                  }[key]
                }
                <input
                  value={design[key]}
                  required={key === 'name'}
                  type={key === 'website' ? 'url' : 'text'}
                  maxLength={key === 'website' ? 300 : key === 'phone' ? 50 : 120}
                  placeholder={key === 'website' ? 'https://example.com' : undefined}
                  onChange={(e) => change({ [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
          <label>
            Logo &middot; PNG or JPEG up to 200 KB and 1,200 pixels wide
            <input
              type="file"
              accept="image/png,image/jpeg"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                setError('');
                if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 200 * 1024) {
                  setError('Choose a PNG or JPEG up to 200 KB.');
                  return;
                }
                const reader = new FileReader();
                reader.onload = () => change({ logo: String(reader.result) });
                reader.onerror = () => setError('Could not read the logo.');
                reader.readAsDataURL(file);
              }}
            />
          </label>
          {error && <span role="alert">{error}</span>}
          {design.logo && (
            <TipButton
              tip="Remove this image from the signature."
              type="button"
              className="text-button"
              onClick={() => change({ logo: '' })}
            >
              Remove logo
            </TipButton>
          )}
          {design.links.map((item, index) => (
            <div key={index} className="form-grid">
              {(['label', 'url'] as const).map((key) => (
                <label key={key}>
                  {key === 'label' ? 'Link text' : 'HTTPS address'}
                  <input
                    type={key === 'label' ? 'text' : 'url'}
                    required
                    value={item[key]}
                    maxLength={key === 'label' ? 50 : 300}
                    onChange={(e) =>
                      change({
                        links: design.links.map((link, i) =>
                          i === index ? { ...link, [key]: e.target.value } : link,
                        ),
                      })
                    }
                  />
                </label>
              ))}
              <TipButton
                tip="Remove this link from the signature."
                type="button"
                className="text-button"
                onClick={() => change({ links: design.links.filter((_, i) => i !== index) })}
              >
                Remove link
              </TipButton>
            </div>
          ))}
          {design.links.length < 3 && (
            <TipButton
              type="button"
              className="text-button"
              tip="Add a named HTTPS link. Up to three links are allowed."
              onClick={() => change({ links: [...design.links, { label: '', url: '' }] })}
            >
              Add link
            </TipButton>
          )}
          <div className="form-grid">
            <Preview design={design} />
            <Preview design={design} dark />
          </div>
          <label>
            Automatic plain text
            <textarea readOnly rows={5} value={signatureText(design)} />
          </label>
          <small>First emails use plain text without the logo or links.</small>
        </>
      )}
    </fieldset>
  );
}

type PublicSignature = { from_name: string; signature: string; design: Signature | null };
export function ProjectSignatures({ projectId }: { projectId: number }) {
  const [rows, setRows] = useState<PublicSignature[] | null>(null);
  const [error, setError] = useState('');
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !rows)
          api<PublicSignature[]>('/projects/' + projectId + '/signatures')
            .then(setRows)
            .catch((e) => setError(e.message));
      }}
    >
      <summary>Mailbox signatures</summary>
      {rows?.map((row, i) => (
        <div key={i}>
          <strong>{row.from_name}</strong>
          {row.design ? (
            <Preview design={row.design} />
          ) : (
            <p className="preserve-text">{row.signature}</p>
          )}
        </div>
      ))}
      {rows?.length === 0 && <small>No signatures saved.</small>}
      {error && <small role="alert">{error}</small>}
    </details>
  );
}
