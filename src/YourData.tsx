import { TipButton } from './ui/InfoTip';
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { ApiError, api, cancelRequest, endRequest, startRequest, type ActiveRequest } from './api';
import { Alert } from './ui';
import './YourData.css';

export interface YourDataProps {
  notify: (message: string) => void;
  readOnly: boolean;
}

interface WorkspaceExport {
  id: number;
  status: 'RUNNING' | 'READY' | 'EXPIRED' | 'FAILED';
  bytes: number | null;
  created_at: string;
  ready_at: string | null;
  expires_at: string | null;
  downloaded_at: string | null;
  error: string | null;
  sha256: string | null;
}

interface StartExportResponse {
  id: number;
  status: 'RUNNING' | 'READY' | 'EXPIRED' | 'FAILED';
}

interface SuppressionImportResponse {
  added: number;
  already: number;
  invalid: number;
}

const dateTime = (stamp: string) => new Date(stamp).toLocaleString();

export function YourData({ notify, readOnly }: YourDataProps) {
  const fileInputId = useId();
  const fileHelpId = useId();
  const [items, setItems] = useState<WorkspaceExport[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const [clock, setClock] = useState(Date.now);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<SuppressionImportResponse | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const importingRef = useRef(false);
  const startingRef = useRef(false);
  const pending = items.some((row) => row.status === 'RUNNING');
  const hasRunningRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    const timer = window.setInterval(() => setClock(Date.now()), 30000);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const activeReq: ActiveRequest = { current: null };
    async function load() {
      const controller = startRequest(activeReq);
      try {
        const list = await api<WorkspaceExport[]>('/workspace/exports', {
          signal: controller.signal,
        });
        if (stopped || activeReq.current !== controller) return;
        setClock(Date.now());
        setItems(list);
        setError('');
        const running = list.some((item) => item.status === 'RUNNING');
        hasRunningRef.current = running;
        if (running) timer = window.setTimeout(() => void load(), 3000);
      } catch (e) {
        if (!stopped && !controller.signal.aborted && activeReq.current === controller) {
          setError((e as Error).message);
          if (hasRunningRef.current && (!(e instanceof ApiError) || e.status < 400 || e.status >= 500)) {
            timer = window.setTimeout(() => void load(), 3000);
          }
        }
      } finally {
        if (endRequest(activeReq, controller) && !stopped) setLoading(false);
      }
    }
    void load();
    return () => {
      stopped = true;
      cancelRequest(activeReq);
      window.clearTimeout(timer);
    };
  }, [revision]);
  async function start() {
    if (readOnly || startingRef.current || pending || loading) return;
    startingRef.current = true;
    setBusy(true);
    setError('');
    try {
      await api<StartExportResponse>('/workspace/export', { method: 'POST' });
      if (!mountedRef.current) return;
      hasRunningRef.current = true;
      notify('Your data export has started. This page updates automatically.');
      setLoading(true);
      refresh((n) => n + 1);
    } catch (e) {
      if (mountedRef.current) setError((e as Error).message);
    } finally {
      startingRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }
  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setSelectedFile(file);
    setImportError(null);
    setImportResult(null);
  };

  const handleImportSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (readOnly || importingRef.current || !selectedFile) {
      return;
    }

    importingRef.current = true;
    setImporting(true);
    setImportError(null);
    setImportResult(null);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      const result = await api<SuppressionImportResponse>('/workspace/suppressions/import', {
        method: 'POST',
        body: formData,
      });
      if (!mountedRef.current) {
        return;
      }
      setImportResult(result);
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      const summary = `Unsubscribe list imported. ${result.added} added, ${result.already} already listed and ${result.invalid} invalid.`;
      notify(summary);
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      const message = (error as Error).message;
      setImportError(message);
      notify(message);
    } finally {
      importingRef.current = false;
      if (mountedRef.current) {
        setImporting(false);
      }
    }
  };

  return (
    <section className="workspace-data" aria-label="Your data">
      <h3>Your data</h3>
      <p>
        The download holds your companies, contacts, emails, calls, deals and unsubscribe lists as
        spreadsheets. It does not hold passwords or keys.
      </p>
      <small>
        Keep the ZIP private. Downloads are available for 24 hours. Request one export per hour, up
        to three in 24 hours.
      </small>
      <div className="workspace-choices">
        <TipButton
          tip="Prepare a downloadable workspace export."
          type="button"
          className="button primary"
          disabled={busy || readOnly || loading || pending}
          onClick={start}
        >
          {busy ? 'Starting export…' : pending ? 'Preparing export…' : 'Download all my data'}
        </TipButton>
        <TipButton
          tip="Reload the latest export status."
          type="button"
          className="button secondary"
          disabled={busy || loading}
          onClick={() => refresh((n) => n + 1)}
        >
          Refresh
        </TipButton>
      </div>
      {error && <Alert>{error}</Alert>}
      <h4>Past exports</h4>
      <div role="status">
        {!items.length && (
          <p>
            {loading
              ? 'Loading exports…'
              : error
                ? 'Could not retrieve exports.'
                : 'No exports yet.'}
          </p>
        )}
        {items.map((item) => {
          const expired =
            item.status === 'EXPIRED' || (item.expires_at && Date.parse(item.expires_at) <= clock);
          const ready = !expired && item.status === 'READY';
          return (
            <div className="data-export-row" key={item.id}>
              <div>
                <strong>
                  Export {item.id} · {dateTime(item.created_at)}
                </strong>
                <small>
                  {expired
                    ? 'Expired'
                    : item.status === 'RUNNING'
                      ? 'Preparing…'
                      : item.status === 'FAILED'
                        ? item.error
                        : 'Ready'}
                  {ready &&
                    item.bytes != null &&
                    ' · ' + Math.ceil(item.bytes / 1024).toLocaleString() + ' KB'}
                  {ready && item.expires_at && ' · Valid until ' + dateTime(item.expires_at)}
                  {item.downloaded_at && ' · Downloaded ' + dateTime(item.downloaded_at)}
                </small>
                {ready && item.sha256 && (
                  <details>
                    <summary>SHA-256</summary>
                    <code>{item.sha256}</code>
                  </details>
                )}
              </div>
              {ready && !readOnly && (
                <a
                  href={'/api/workspace/exports/' + item.id + '/download'}
                  className="button secondary"
                  download
                >
                  Download
                </a>
              )}
            </div>
          );
        })}
      </div>
      <h4>Import my unsubscribe list</h4>
      <form onSubmit={handleImportSubmit}>
        <label htmlFor={fileInputId}>Unsubscribe list file</label>
        <small id={fileHelpId}>
          Choose a CSV with an email column or a text file with one address per line. Maximum 50,000
          addresses and 2 MB. Imported addresses stop receiving email immediately across all
          projects.
        </small>
        <input
          id={fileInputId}
          ref={fileInputRef}
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          onChange={handleFileChange}
          disabled={readOnly || importing}
          aria-describedby={fileHelpId}
        />
        <TipButton
          tip="Import addresses that must not receive outreach."
          className="button secondary"
          type="submit"
          disabled={readOnly || importing || !selectedFile}
        >
          {importing ? 'Importing list…' : 'Import my unsubscribe list'}
        </TipButton>
      </form>
      {importError && <Alert>{importError}</Alert>}
      {importResult && (
        <p role="status">
          {importResult.added} added, {importResult.already} already listed and{' '}
          {importResult.invalid} invalid.
        </p>
      )}
      <small>To close your workspace and delete its data, ask your account manager.</small>
    </section>
  );
}
