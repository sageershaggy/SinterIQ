import { useEffect, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { WHATSAPP_SWITCH_OFF_NOTICE, type WhatsAppSettingsState } from '../shared/whatsapp';
import { api, json } from './api';
import { Alert, Badge, InfoTip, Spinner } from './ui';
import './CompanyWhatsApp.css';

export function WhatsAppSettings({ notify }: { notify: (message: string) => void }) {
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<WhatsAppSettingsState>('/settings/whatsapp')
      .then((data) => {
        if (!cancelled) {
          setEnabled(data.enabled);
          setError('');
        }
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function toggle(next: boolean) {
    setBusy(true);
    setError('');
    try {
      const saved = await api<WhatsAppSettingsState>('/settings/whatsapp', {
        method: 'PUT',
        body: json({ enabled: next }),
      });
      setEnabled(saved.enabled);
      notify(
        saved.enabled
          ? 'WhatsApp click-to-chat is switched on.'
          : 'WhatsApp click-to-chat is switched off.',
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="whatsapp-settings-heading">
      <div className="section-title">
        <h2 id="whatsapp-settings-heading">
          <MessageCircle size={19} />
          WhatsApp click-to-chat
        </h2>
        <InfoTip id="settings.whatsapp_save" />
      </div>
      {error && <Alert>{error}</Alert>}
      {loading ? (
        <Spinner text="Loading…" />
      ) : (
        <label className="whatsapp-settings-toggle">
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy}
            onChange={(event) => void toggle(event.target.checked)}
          />
          <span className="whatsapp-settings-text">
            <strong>WhatsApp click-to-chat</strong>
            <small>{WHATSAPP_SWITCH_OFF_NOTICE}</small>
          </span>
          <Badge value={enabled ? 'ready' : 'draft'}>{enabled ? 'On' : 'Off'}</Badge>
        </label>
      )}
    </section>
  );
}
