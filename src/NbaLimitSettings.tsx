import { useEffect, useId, useState } from 'react';
import { api, json } from './api';
import { Alert, InfoTip } from './ui';

type NbaSettings = { daily_limit: number; used_today: number };

/** Manager-only: how many Next action rankings this project may use per day (0 = rules only). */
export function NbaLimitSettingView({
  value,
  usedToday,
  disabled,
  saving,
  error,
  onChange,
  onSave,
}: {
  value: string;
  usedToday: number;
  disabled: boolean;
  saving: boolean;
  error: string;
  onChange: (value: string) => void;
  onSave: () => void;
}) {
  const hintId = useId();
  return (
    <div className="project-ai-block">
      <h3>
        Next action ranking <InfoTip id="project.nba_daily_limit" />
      </h3>
      {error && <Alert>{error}</Alert>}
      <label>
        Daily ranking limit
        <input
          type="number"
          name="nba_daily_limit"
          min={0}
          max={5000}
          step={1}
          value={value}
          disabled={disabled || saving}
          aria-describedby={hintId}
          onChange={(e) => onChange(e.target.value)}
        />
        <small id={hintId} className="muted">
          Used today: {usedToday.toLocaleString('en-US')}. 0 shows the rules order only.
        </small>
      </label>
      <button
        type="button"
        className="button small secondary"
        disabled={disabled || saving}
        onClick={onSave}
      >
        Save limit
      </button>
    </div>
  );
}

export function NbaLimitSetting({ projectId, disabled }: { projectId: number; disabled: boolean }) {
  const path = `/projects/${projectId}/nba/settings`;
  const [data, setData] = useState<NbaSettings | null>(null);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    api<NbaSettings>(path, { signal: controller.signal })
      .then((result) => {
        setData(result);
        setValue(String(result.daily_limit));
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError((e as Error).message);
      });
    return () => controller.abort();
  }, [path]);
  async function save() {
    const limit = Number(value);
    if (!Number.isInteger(limit) || limit < 0 || limit > 5000) {
      setError('Choose a daily limit from 0 to 5000.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const result = await api<NbaSettings>(path, {
        method: 'PUT',
        body: json({ daily_limit: limit }),
      });
      setData(result);
      setValue(String(result.daily_limit));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  if (!data && !error) return null;
  return (
    <NbaLimitSettingView
      value={value}
      usedToday={data?.used_today ?? 0}
      disabled={disabled || !data}
      saving={saving}
      error={error}
      onChange={setValue}
      onSave={() => void save()}
    />
  );
}
