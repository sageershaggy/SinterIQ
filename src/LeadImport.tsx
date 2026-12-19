import { TipButton } from './ui/InfoTip';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, Download, FileText, ScanLine, Sparkles, Upload } from 'lucide-react';
import { api, json, label } from './api';
import { ActionWithTip, Alert, DataTable, Modal, NewBadge, Spinner } from './ui';
import { csvCell } from '../shared/csv';
import { stageLabels } from '../shared/stages';
import type { ImtLists } from '../shared/campaigns';
import type { Assignee } from '../shared/types';
import {
  notScreened,
  screenBatchSize,
  type ExistingLead,
  type ImportPreview,
  type ImportProblem,
  type ImportRowsResult,
  type PreviewRow,
  type ScreenVerdict,
} from '../shared/lead-import';
import './AssignDialog.css';
import { SelectedQualification } from './QualificationConfirm';
import './LeadImport.css';
import './WorkspaceLists.css';

/** Verdicts by file line, so a row keeps its verdict whichever batch it was screened in. */
type Verdicts = Record<number, ScreenVerdict>;
/** off: never screened · running · stopped: some rows were left unscreened · done. */
type ScreenState = 'off' | 'running' | 'stopped' | 'done';

const number = (count: number) => count.toLocaleString('en-US');
const plural = (count: number, one: string, many = one + 's') =>
  number(count) + ' ' + (count === 1 ? one : many);
/** Lists stay readable on a phone; the CSV download carries every row. */
const listLimit = 300;

/**
 * A verdict the screen never actually reached: the provider failed on that row, or left it out
 * of its answer. It arrives shaped like an UNCLEAR, but nothing judged the row, and the server
 * deliberately does not remember it (server/screen-cache.ts) so it is asked again next time.
 * Counting it as "Not enough information" is what made the same file give different numbers on
 * every import: whichever rows happened to fail moved out of Passes and Rejected that run.
 */
const unanswered = (verdict: ScreenVerdict | undefined) =>
  !verdict || verdict.reason === notScreened;

/**
 * Where each previewed row stands. Duplicates are always their own group: never screened. A row
 * that repeats an earlier row of the same file is counted once, with that earlier row: never
 * screened and never imported a second time, so adding the same leads again keeps the counts.
 */
function groupRows(preview: ImportPreview, verdicts: Verdicts, screened: boolean) {
  const groups = {
    ready: [] as PreviewRow[],
    pass: [] as PreviewRow[],
    unclear: [] as PreviewRow[],
    rejected: [] as PreviewRow[],
    unscreened: [] as PreviewRow[],
    duplicate: [] as PreviewRow[],
    repeated: [] as PreviewRow[],
  };
  for (const row of preview.rows) {
    const verdict = verdicts[row.row]?.verdict;
    if (row.duplicate || verdict === 'DUPLICATE') groups.duplicate.push(row);
    else if (row.repeat_of) groups.repeated.push(row);
    else if (!screened) groups.ready.push(row);
    else if (unanswered(verdicts[row.row])) groups.unscreened.push(row);
    else if (verdict === 'PASS') groups.pass.push(row);
    else if (verdict === 'REJECT') groups.rejected.push(row);
    else groups.unclear.push(row);
  }
  return groups;
}
/**
 * What the lead already in the project holds, which an import keeps: it never creates a second
 * lead and never changes a status, score or run.
 */
function standingOf(existing: ExistingLead) {
  if (!existing.status) return '';
  if (existing.status === 'UNREVIEWED') return ' · not qualified yet';
  return (
    ' · ' +
    label(existing.status) +
    (existing.score === null || existing.score === undefined
      ? ''
      : ', ' + existing.score + '/100') +
    (existing.stale ? ' (out of date)' : '') +
    (existing.archived ? ', archived' : '') +
    ', kept as it is'
  );
}
const verdictLabel = (verdict: ScreenVerdict | undefined) =>
  !verdict
    ? notScreened
    : verdict.verdict === 'REJECT'
      ? 'Rejected'
      : verdict.verdict === 'PASS'
        ? 'Passes'
        : 'Not enough information';

/**
 * The rows the screen left out, as the file had them plus the verdict and its reason, so they
 * can be fixed and uploaded in the next batch. Built here because the server never stored them.
 */
function downloadLeftOut(
  filename: string,
  preview: ImportPreview,
  rows: PreviewRow[],
  verdicts: Verdicts,
) {
  const lines = [
    [...preview.columns, 'screen_verdict', 'screen_reason'],
    ...rows.map((row) => [
      ...row.cells,
      verdictLabel(verdicts[row.row]),
      verdicts[row.row]?.reason || notScreened,
    ]),
  ].map((cells) => cells.map(csvCell).join(','));
  const url = URL.createObjectURL(
    new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.replace(/\.[^.]+$/, '') + '-rejected-rows.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ImportModal({
  projectId,
  isAdmin,
  onClose,
  onImported,
}: {
  projectId: number;
  isAdmin: boolean;
  onClose: () => void;
  onImported: (text: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const base = '/projects/' + projectId + '/leads/import';
  const [file, setFile] = useState<File | null>(null),
    [preview, setPreview] = useState<ImportPreview | null>(null),
    [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const [screenOn, setScreenOn] = useState(false),
    [screenState, setScreenState] = useState<ScreenState>('off'),
    [verdicts, setVerdicts] = useState<Verdicts>({}),
    [progress, setProgress] = useState({ done: 0, upTo: 0, total: 0 }),
    [stopping, setStopping] = useState(false);
  const [include, setInclude] = useState({
    pass: true,
    unclear: false,
    rejected: false,
    unscreened: false,
  });
  const [onDuplicate, setOnDuplicate] = useState<'skip' | 'update'>('skip');
  const [listName, setListName] = useState('');
  const [previousLists, setPreviousLists] = useState<string[]>([]);
  const [imtLists, setImtLists] = useState<ImtLists | null>(null);
  const [selectedLane, setSelectedLane] = useState('');
  const [selectedChannel, setSelectedChannel] = useState('');
  const [members, setMembers] = useState<Assignee[]>([]);
  const [assignChoice, setAssignChoice] = useState<'even' | number | null>(null);
  const [reassignExisting, setReassignExisting] = useState(false);
  const listNameId = useId();
  const listSuggestionsId = useId();
  const laneSelectId = useId();
  const channelSelectId = useId();
  const [sheet, setSheet] = useState('');
  const [filterCity, setFilterCity] = useState('');
  const [filterIndustry, setFilterIndustry] = useState('');
  const [filterRole, setFilterRole] = useState('');
  const [rowStart, setRowStart] = useState('');
  const [rowEnd, setRowEnd] = useState('');
  const [slicerOpen, setSlicerOpen] = useState(false);
  const [result, setResult] = useState<(ImportRowsResult & { summary: string }) | null>(null);
  const stop = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      // Closing the dialog stops screening after the batch in flight; nothing else is spent.
      mounted.current = false;
      stop.current = true;
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    api<{ lists: string[] }>(base + '/lists')
      .then((res) => {
        if (!cancelled) setPreviousLists(res.lists);
      })
      .catch(() => {});
    api<ImtLists>('/settings/imt-lists')
      .then((res) => {
        if (!cancelled) setImtLists(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [base]);
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    api<Assignee[]>('/projects/' + projectId + '/assignees')
      .then((list) => {
        if (!cancelled) setMembers(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isAdmin, projectId]);

  const bdas = members.filter((member) => member.role === 'researcher');
  const screened = screenState !== 'off';
  const groups = preview && groupRows(preview, verdicts, screened);
  const chosen = !groups
    ? []
    : screened
      ? [
          ...(include.pass ? groups.pass : []),
          ...(include.unclear ? groups.unclear : []),
          ...(include.rejected ? groups.rejected : []),
          ...(include.unscreened ? groups.unscreened : []),
        ]
      : groups.ready;
  const canShareEvenly = isAdmin && chosen.length > 1 && bdas.length > 0;
  const effectiveAssign = assignChoice === 'even' && !canShareEvenly ? null : assignChoice;
  const assignTo = typeof effectiveAssign === 'number' ? effectiveAssign : null;
  const leftOut = {
    rejected: groups && screened && !include.rejected ? groups.rejected : [],
    unclear: groups && screened && !include.unclear ? groups.unclear : [],
    unscreened: groups && screened && !include.unscreened ? groups.unscreened : [],
  };
  const leftOutRows = [...leftOut.rejected, ...leftOut.unclear, ...leftOut.unscreened].sort(
    (a, b) => a.row - b.row,
  );
  const ownedByOthers =
    !preview || assignTo === null
      ? 0
      : (() => {
          const ids = new Set<number>();
          for (const row of preview.rows) {
            const dup = row.duplicate;
            if (dup && dup.assigned_to != null && dup.assigned_to !== assignTo) ids.add(dup.id);
          }
          return ids.size;
        })();

  async function read(
    next: File,
    overrides?: {
      sheet?: string;
      filterCity?: string;
      filterIndustry?: string;
      filterRole?: string;
      rowStart?: string;
      rowEnd?: string;
    },
  ) {
    const isNewFile = next !== file;
    const opts = isNewFile
      ? { sheet: '', filterCity: '', filterIndustry: '', filterRole: '', rowStart: '', rowEnd: '' }
      : {
          sheet: overrides?.sheet ?? sheet,
          filterCity: overrides?.filterCity ?? filterCity,
          filterIndustry: overrides?.filterIndustry ?? filterIndustry,
          filterRole: overrides?.filterRole ?? filterRole,
          rowStart: overrides?.rowStart ?? rowStart,
          rowEnd: overrides?.rowEnd ?? rowEnd,
        };
    if (isNewFile) {
      setFile(next);
      setSheet('');
      setFilterCity('');
      setFilterIndustry('');
      setFilterRole('');
      setRowStart('');
      setRowEnd('');
      setSlicerOpen(false);
      setReassignExisting(false);
    }
    setPreview(null);
    setResult(null);
    setVerdicts({});
    setScreenState('off');
    setError('');
    setBusy('Reading file…');
    try {
      const data = new FormData();
      data.set('file', next);
      if (opts.sheet) data.set('sheet', opts.sheet);
      if (opts.filterCity.trim()) data.set('filter_city', opts.filterCity.trim());
      if (opts.filterIndustry.trim()) data.set('filter_industry', opts.filterIndustry.trim());
      if (opts.filterRole.trim()) data.set('filter_role', opts.filterRole.trim());
      if (opts.rowStart.trim()) data.set('row_start', opts.rowStart.trim());
      if (opts.rowEnd.trim()) data.set('row_end', opts.rowEnd.trim());
      const loaded = await api<ImportPreview>(base + '/preview', { method: 'POST', body: data });
      if (!mounted.current) return;
      setPreview(loaded);
      if (loaded.active_sheet) setSheet(loaded.active_sheet);
      if (loaded.truncated || (loaded.sheets && loaded.sheets.length > 1)) setSlicerOpen(true);
      setScreenOn(false);
      if (isAdmin) {
        const freshCount = loaded.rows.filter((r) => !r.duplicate && !r.repeat_of).length;
        setAssignChoice(freshCount > 1 && bdas.length > 0 ? 'even' : null);
      }
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
    } finally {
      if (mounted.current) setBusy('');
    }
  }
  /** Screens in batches the server accepts, so progress shows and Stop answers within a batch. */
  async function screen(rows: PreviewRow[]) {
    stop.current = false;
    setStopping(false);
    setError('');
    setScreenState('running');
    let done = 0;
    for (let start = 0; start < rows.length; start += screenBatchSize) {
      if (stop.current || !mounted.current) break;
      const batch = rows.slice(start, start + screenBatchSize);
      setProgress({ done, upTo: done + batch.length, total: rows.length });
      try {
        const answer = await api<{ verdicts: ScreenVerdict[] }>(base + '/screen', {
          method: 'POST',
          body: json({ rows: batch.map((row) => row.lead) }),
        });
        if (!mounted.current) return;
        setVerdicts((current) => {
          const next = { ...current };
          for (const verdict of answer.verdicts)
            if (batch[verdict.index]) next[batch[verdict.index].row] = verdict;
          return next;
        });
        done += batch.length;
      } catch (e) {
        // A refused batch (a rate limit, a provider error) stops the pass; what was screened stays.
        if (mounted.current) setError((e as Error).message);
        break;
      }
    }
    if (!mounted.current) return;
    setStopping(false);
    setScreenState(done < rows.length ? 'stopped' : 'done');
  }
  async function importChosen() {
    if (!preview || !groups) return;
    const cleanList = listName.trim();
    if (!cleanList) {
      setError('Write which database this list is from.');
      return;
    }
    setBusy('Importing…');
    setError('');
    try {
      // Rows already in the project go along: the server skips or updates them by its own
      // matching, exactly as a file import does, and reports them back.
      const rows = [...chosen, ...groups.duplicate].sort((a, b) => a.row - b.row);
      const imported = await api<ImportRowsResult>(base + '/rows', {
        method: 'POST',
        body: json({
          list_name: cleanList,
          ...(selectedLane ? { lane: selectedLane } : {}),
          ...(selectedChannel ? { channel: selectedChannel } : {}),
          leads: rows.map((row) => (row.derived_name ? { ...row.lead, name: '' } : row.lead)),
          on_duplicate: onDuplicate,
          ...(isAdmin && effectiveAssign === 'even'
            ? { assign_mode: 'even' as const }
            : isAdmin && assignTo !== null
              ? {
                  assign_to: assignTo,
                  ...(reassignExisting && ownedByOthers > 0 ? { reassign_existing: true } : {}),
                }
              : {}),
          ...(screened
            ? {
                screened: {
                  rejected: leftOut.rejected.length,
                  unclear: leftOut.unclear.length + leftOut.unscreened.length,
                },
              }
            : {}),
        }),
      });
      if (!mounted.current) return;
      const kept = [number(imported.created) + ' imported'];
      if (imported.updated) kept.push(number(imported.updated) + ' updated');
      if (imported.contacts_added)
        kept.push(plural(imported.contacts_added, 'decision-maker contact') + ' saved');
      if (imported.skipped) kept.push(number(imported.skipped) + ' already in this project');
      if (groups.repeated.length)
        kept.push(plural(groups.repeated.length, 'repeated row') + ' grouped/counted once');
      const out = [
        leftOut.rejected.length ? number(leftOut.rejected.length) + ' rejected' : '',
        leftOut.unclear.length ? number(leftOut.unclear.length) + ' not enough information' : '',
        leftOut.unscreened.length ? number(leftOut.unscreened.length) + ' not screened' : '',
      ].filter(Boolean);
      const summary = [...kept, ...out].join(' · ') + (out.length ? ' (not imported)' : '');
      const assignText =
        imported.assigned_by_person && imported.assigned_by_person.length > 0
          ? imported.assigned_by_person.map((item) => item.name + ': ' + item.count).join(', ')
          : 'No person yet: ' + imported.created;
      const toast =
        imported.created > 0
          ? plural(imported.created, 'company', 'companies') + ' added. ' + assignText
          : summary + '.';
      setResult({ ...imported, summary: imported.created > 0 ? toast : summary });
      onImported(toast);
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
    } finally {
      if (mounted.current) setBusy('');
    }
  }
  const toScreen = groups ? groups.ready.length : 0;
  // The file's other columns that travel with the leads as list data, as the server labelled them.
  const listColumns = preview
    ? [...new Set(preview.rows.flatMap((row) => Object.keys(row.lead.list_data ?? {})))]
    : [];
  const reasonOf = (row: PreviewRow) =>
    row.duplicate
      ? 'Already in IMT' +
        (row.duplicate.stage ? ' · ' + stageLabels[row.duplicate.stage] : '') +
        standingOf(row.duplicate) +
        '.'
      : row.repeat_of
        ? 'Same as row ' + row.repeat_of
        : verdicts[row.row]?.reason || '';
  const newRowsCount = preview
    ? preview.rows.filter((r) => !r.duplicate && !r.repeat_of).length
    : 0;
  const previewSummaryLine =
    preview && groups
      ? [
          plural(newRowsCount, 'new company', 'new companies'),
          number(groups.duplicate.length) + ' already here',
          ...(preview.missing_counts.contact_phone > 0
            ? [number(preview.missing_counts.contact_phone) + ' without a phone number']
            : []),
          ...(preview.missing_counts.contact_email > 0
            ? [number(preview.missing_counts.contact_email) + ' without an email']
            : []),
        ].join(', ') + '.'
      : '';
  // Rows answered from an earlier screen of the same rows against the same published training.
  const reused = Object.values(verdicts).filter((verdict) => verdict.reused).length;
  const downloadButton = leftOutRows.length > 0 && preview && file && (
    <TipButton
      tip="Download rows left out by screening, including rows still unchecked."
      className="text-button"
      type="button"
      onClick={() => downloadLeftOut(file.name, preview, leftOutRows, verdicts)}
    >
      <Download size={15} />
      Download rejected rows (CSV)
    </TipButton>
  );

  return (
    <Modal title="Upload a database" onClose={onClose}>
      {confirming && result && (
        <SelectedQualification
          projectId={projectId}
          ids={result.created_ids}
          onClose={() => setConfirming(false)}
          onStarted={(message) => {
            onImported(message);
            onClose();
          }}
        />
      )}
      <div className="form-stack lead-import">
        {!preview && (
          <>
            <p className="muted">
              Import up to 5,000 leads per batch from CSV, TSV, plain text, JSON or multi-sheet
              Excel (.xlsx) files up to 50 MB (including Apollo exports and large directories).
              Filter by city, industry, title, sheet, or row range before importing — nothing is
              saved until you confirm.
            </p>
            <div className="csv-example">
              <strong>CSV column headers</strong>
              <code>
                name,website,country,city,industry,employee_count,contact_name,contact_role,contact_email,contact_phone,company_email,company_phone,company_linkedin,address,notes
              </code>
              <small>
                Apollo &amp; directory columns are recognised automatically: Company Name, First
                Name + Last Name, Title / Designation, Category / Business Activity, # Employees,
                Mobile/Direct/Corporate Phone, Person LinkedIn URL. Multiple rows for the same
                company are grouped into decision-maker contacts automatically.
              </small>
            </div>
            <a className="text-button" href="/branding/leads-template.csv" download>
              <Download size={15} />
              Download CSV template
            </a>
            <label className="upload-zone">
              <Upload size={27} />
              <strong>{file?.name || 'Choose a CSV or XLSX file'}</strong>
              <small>CSV · TSV · TXT · JSON · XLSX — up to 50 MB, sliced to 5,000 rows/batch</small>
              <input
                type="file"
                accept=".csv,.tsv,.txt,.json,.xlsx,text/csv,application/json"
                disabled={Boolean(busy)}
                onChange={(e) => {
                  const next = e.target.files?.[0];
                  if (next) void read(next);
                }}
              />
            </label>
          </>
        )}

        {preview && groups && file && !result && (
          <>
            <div className="import-file">
              <FileText size={17} />
              <span>
                <strong>{file.name}</strong>
                <small>
                  {plural(preview.total, 'row')} loaded
                  {preview.total_in_file && preview.total_in_file !== preview.total
                    ? ` (of ${number(preview.total_in_file)} in ${preview.active_sheet || 'file'})`
                    : ''}
                  {preview.grouped_contacts
                    ? ` · ${plural(preview.grouped_contacts, 'extra decision-maker')} grouped onto companies`
                    : ''}
                </small>
                {listColumns.length > 0 && (
                  <small>Also kept with each lead: {listColumns.join(', ')}</small>
                )}
              </span>
              {screenState !== 'running' && !busy && (
                <TipButton
                  tip="Show or hide sheet and filter options."
                  type="button"
                  className="text-button"
                  onClick={() => setSlicerOpen((open) => !open)}
                >
                  {slicerOpen ? 'Hide sheet & filters' : 'Filter / slice file'}
                </TipButton>
              )}
              {screenState !== 'running' && !busy && (
                <label className="text-button import-file-change">
                  Choose another file
                  <input
                    type="file"
                    accept=".csv,.tsv,.txt,.json,.xlsx,text/csv,application/json"
                    onChange={(e) => {
                      const next = e.target.files?.[0];
                      if (next) void read(next);
                    }}
                  />
                </label>
              )}
            </div>
            {preview.truncated && (
              <Alert>
                Showing the first {number(preview.total)} of{' '}
                {number(preview.matched_count ?? preview.total)} matching rows. Use the filters or
                row range below to target a specific slice without editing the file in Excel.
              </Alert>
            )}
            {slicerOpen && screenState !== 'running' && (
              <div className="import-slicer">
                {preview.sheets && preview.sheets.length > 1 && (
                  <label>
                    Worksheet
                    <select
                      value={sheet || preview.active_sheet || preview.sheets[0]}
                      onChange={(e) => {
                        const nextSheet = e.target.value;
                        setSheet(nextSheet);
                        void read(file, { sheet: nextSheet });
                      }}
                    >
                      {preview.sheets.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  City / Country contains
                  <input
                    type="text"
                    placeholder="e.g. Dubai"
                    value={filterCity}
                    onChange={(e) => setFilterCity(e.target.value)}
                  />
                </label>
                <label>
                  Industry / Category contains
                  <input
                    type="text"
                    placeholder="e.g. trading"
                    value={filterIndustry}
                    onChange={(e) => setFilterIndustry(e.target.value)}
                  />
                </label>
                <label>
                  Role / Title contains (comma-separated)
                  <input
                    type="text"
                    placeholder="e.g. CEO, Managing Director, GM"
                    value={filterRole}
                    onChange={(e) => setFilterRole(e.target.value)}
                  />
                </label>
                <label>
                  Row start
                  <input
                    type="number"
                    min={1}
                    placeholder="1"
                    value={rowStart}
                    onChange={(e) => setRowStart(e.target.value)}
                  />
                </label>
                <label>
                  Row end
                  <input
                    type="number"
                    min={1}
                    placeholder={preview.total_in_file ? String(preview.total_in_file) : '5000'}
                    value={rowEnd}
                    onChange={(e) => setRowEnd(e.target.value)}
                  />
                </label>
                <div className="import-slicer-actions">
                  <TipButton
                    tip="Limit the import to matching rows."
                    type="button"
                    className="button secondary"
                    disabled={Boolean(busy)}
                    onClick={() => void read(file)}
                  >
                    Apply filters
                  </TipButton>
                  <TipButton
                    tip="Reset the import filters."
                    type="button"
                    className="text-button"
                    disabled={Boolean(busy)}
                    onClick={() => {
                      setFilterCity('');
                      setFilterIndustry('');
                      setFilterRole('');
                      setRowStart('');
                      setRowEnd('');
                      void read(file, {
                        filterCity: '',
                        filterIndustry: '',
                        filterRole: '',
                        rowStart: '',
                        rowEnd: '',
                      });
                    }}
                  >
                    Reset
                  </TipButton>
                </div>
              </div>
            )}
            <ProblemList
              summary={plural(preview.problems.length, 'row') + ' cannot be imported'}
              items={preview.problems}
            />
            <ProblemList
              summary={
                plural(preview.warnings.length, 'row has', 'rows have') +
                ' no usable website; it will be left blank'
              }
              items={preview.warnings}
            />

            <div className="import-list-name">
              <label htmlFor={listNameId}>Which database is this from?</label>
              <input
                id={listNameId}
                type="text"
                list={previousLists.length > 0 ? listSuggestionsId : undefined}
                maxLength={120}
                value={listName}
                disabled={Boolean(busy)}
                placeholder="e.g. GCC IT Channel Distributors"
                onChange={(e) => setListName(e.target.value)}
              />
              {previousLists.length > 0 && (
                <datalist id={listSuggestionsId}>
                  {previousLists.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              )}
            </div>

            {imtLists && (
              <div className="import-lane-channel">
                <label htmlFor={laneSelectId}>
                  Lane
                  <select
                    id={laneSelectId}
                    value={selectedLane}
                    disabled={Boolean(busy)}
                    onChange={(e) => setSelectedLane(e.target.value)}
                  >
                    <option value="">No lane</option>
                    {imtLists.lanes.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </label>
                <label htmlFor={channelSelectId}>
                  Channel
                  <select
                    id={channelSelectId}
                    value={selectedChannel}
                    disabled={Boolean(busy)}
                    onChange={(e) => setSelectedChannel(e.target.value)}
                  >
                    <option value="">Database (default)</option>
                    {imtLists.channels.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}

            {screenState === 'off' && (
              <>
                <div className="import-preview-wrap">
                  <DataTable
                    label="Import preview"
                    className="workspace-list import-preview-table"
                    head={
                      <>
                        <th>Company</th>
                        <th>Person</th>
                        <th>Email</th>
                        <th>Phone</th>
                      </>
                    }
                  >
                    {preview.rows.slice(0, 30).map((row) => (
                      <tr key={row.row}>
                        <td data-label="Company">
                          <strong>{row.lead.name}</strong>
                          {(row.lead.industry || row.lead.city) && (
                            <small className="import-preview-sub">
                              {[row.lead.industry, row.lead.city].filter(Boolean).join(' · ')}
                            </small>
                          )}
                          {row.other_projects && row.other_projects.length > 0 && (
                            <small className="import-preview-sub">
                              Also in {row.other_projects.join(', ')}
                            </small>
                          )}
                        </td>
                        <td data-label="Person">
                          {row.lead.contact_name ? (
                            row.lead.contact_name
                          ) : (
                            <span className="import-missing-chip">Missing</span>
                          )}
                        </td>
                        <td data-label="Email">
                          {row.duplicate ? (
                            <span className="import-status-chip">
                              Already in IMT
                              {row.duplicate.stage ? ' · ' + stageLabels[row.duplicate.stage] : ''}
                            </span>
                          ) : row.repeat_of ? (
                            <span className="import-status-chip">Same as row {row.repeat_of}</span>
                          ) : row.missing.includes('contact_email') ? (
                            <span className="import-missing-chip">Missing</span>
                          ) : (
                            row.lead.contact_email
                          )}
                        </td>
                        <td data-label="Phone" className="import-preview-phone">
                          {row.duplicate || row.repeat_of ? (
                            row.lead.contact_phone || <span className="muted">—</span>
                          ) : row.missing.includes('contact_phone') ? (
                            <span className="import-missing-chip">Missing</span>
                          ) : (
                            row.lead.contact_phone
                          )}
                        </td>
                      </tr>
                    ))}
                  </DataTable>
                  {preview.rows.length > 30 && (
                    <p className="import-preview-more">
                      Showing the first 30 of {number(preview.rows.length)} rows.
                    </p>
                  )}
                </div>
                <p className="import-summary-line">{previewSummaryLine}</p>
              </>
            )}

            {screenState === 'running' && (
              <div className="import-progress" role="status">
                <div className="import-progress-line">
                  <ScanLine size={16} />
                  <strong>
                    Screening {number(progress.upTo)} of {number(progress.total)}…
                  </strong>
                  <TipButton
                    tip="Stop screening after the current batch."
                    className="button secondary"
                    type="button"
                    disabled={stopping}
                    onClick={() => {
                      stop.current = true;
                      setStopping(true);
                    }}
                  >
                    {stopping ? 'Stopping…' : 'Stop'}
                  </TipButton>
                </div>
                <div className="import-progress-bar">
                  <span
                    style={{ width: (progress.done / Math.max(progress.total, 1)) * 100 + '%' }}
                  />
                </div>
                <small>
                  {groups.pass.length} pass · {groups.rejected.length} rejected ·{' '}
                  {groups.unclear.length} not enough information so far
                </small>
              </div>
            )}

            {(screenState === 'stopped' || screenState === 'done') && (
              <>
                <p className="import-screen-status">
                  {screenState === 'done' && !groups.unscreened.length
                    ? 'Quick screen finished. Choose what to import.'
                    : (screenState === 'done'
                        ? 'Quick screen finished. '
                        : 'Quick screen stopped. ') +
                      plural(groups.unscreened.length, 'row was', 'rows were') +
                      ' not screened.'}
                  {reused > 0 && (
                    <small className="import-screen-reused">
                      {plural(reused, 'row was', 'rows were')} screened before against this training
                      version and kept the same verdict.
                    </small>
                  )}
                  {/*
                    Offered whenever rows are still unanswered, however the run ended: a row the
                    provider failed on is not a verdict, and asking again is what gets it one.
                  */}
                  {groups.unscreened.length > 0 && (
                    <ActionWithTip id="companies.import_screen">
                      <button
                        className="text-button"
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => void screen(groups.unscreened)}
                      >
                        Screen the rest
                      </button>
                    </ActionWithTip>
                  )}
                </p>
                <ImportGroup
                  tone="pass"
                  title="Passes"
                  hint="Likely fit, from what the row says."
                  rows={groups.pass}
                  reasonOf={reasonOf}
                  verdicts={verdicts}
                  checked={include.pass}
                  onCheck={(pass) => setInclude({ ...include, pass })}
                />
                <ImportGroup
                  tone="unclear"
                  title="Not enough information"
                  hint="The row is too thin to judge. Tick to import these and let the detailed qualification decide."
                  rows={groups.unclear}
                  reasonOf={reasonOf}
                  verdicts={verdicts}
                  checked={include.unclear}
                  onCheck={(unclear) => setInclude({ ...include, unclear })}
                />
                {groups.unscreened.length > 0 && (
                  <ImportGroup
                    tone="unclear"
                    title="Not screened"
                    hint="Screening stopped before these rows."
                    rows={groups.unscreened}
                    reasonOf={() => notScreened}
                    checked={include.unscreened}
                    onCheck={(unscreened) => setInclude({ ...include, unscreened })}
                  />
                )}
                <ImportGroup
                  tone="rejected"
                  title="Rejected"
                  hint="The row itself matches an exclusion or misses a must-have."
                  rows={groups.rejected}
                  reasonOf={reasonOf}
                  verdicts={verdicts}
                >
                  {groups.rejected.length > 0 && (
                    <label className="checkbox-label import-also">
                      <input
                        type="checkbox"
                        checked={include.rejected}
                        onChange={(e) => setInclude({ ...include, rejected: e.target.checked })}
                      />
                      Also import rejected rows
                    </label>
                  )}
                </ImportGroup>
              </>
            )}

            {groups.duplicate.length > 0 && screenState !== 'running' && (
              <ImportGroup
                tone="duplicate"
                title="Already in this project"
                hint="Matched on company name or website domain. Never sent to the AI, never added twice, and their qualification and score stay as they are. Updating never replaces a value research verified or your team typed."
                rows={groups.duplicate}
                reasonOf={reasonOf}
              >
                <select
                  value={onDuplicate}
                  aria-label="When a company is already in this project"
                  disabled={Boolean(busy)}
                  onChange={(e) => setOnDuplicate(e.target.value as 'skip' | 'update')}
                >
                  <option value="skip">Skip them and keep what is already there</option>
                  <option value="update">Update them with the details in this file</option>
                </select>
              </ImportGroup>
            )}
            {groups.repeated.length > 0 && screenState !== 'running' && (
              <ImportGroup
                tone="duplicate"
                title="Repeated in this file"
                hint="The same company as an earlier row (name or website domain). Counted, screened and imported once, with that row."
                rows={groups.repeated}
                reasonOf={reasonOf}
              />
            )}
            {isAdmin && screenState !== 'running' && (
              <div className="import-assign">
                <span className="import-assign-label">Who checks these companies?</span>
                <div
                  className="assign-pick-grid"
                  role="group"
                  aria-label="Who checks these companies?"
                >
                  {canShareEvenly && (
                    <TipButton
                      tip="Share imported companies among active BDAs by the number waiting for a check."
                      type="button"
                      className="assign-pick-card"
                      aria-pressed={effectiveAssign === 'even'}
                      disabled={Boolean(busy)}
                      onClick={() => {
                        setAssignChoice('even');
                        setReassignExisting(false);
                      }}
                    >
                      <strong>Share evenly</strong>
                      <span>Everyone in business development gets the same number</span>
                    </TipButton>
                  )}
                  {bdas.map((member) => (
                    <TipButton
                      tip="Assign imported companies to this person."
                      key={member.id}
                      type="button"
                      className="assign-pick-card"
                      aria-pressed={effectiveAssign === member.id}
                      disabled={Boolean(busy)}
                      onClick={() => setAssignChoice(member.id)}
                    >
                      <strong>{member.name}</strong>
                      <span>{member.open_count} waiting for a check now</span>
                    </TipButton>
                  ))}
                  <TipButton
                    tip="Skip manual assignment. Project rules may still assign new companies."
                    type="button"
                    className="assign-pick-card"
                    aria-pressed={effectiveAssign === null}
                    disabled={Boolean(busy)}
                    onClick={() => {
                      setAssignChoice(null);
                      setReassignExisting(false);
                    }}
                  >
                    <strong>Decide later</strong>
                    <span>Goes to the &ldquo;No person yet&rdquo; list</span>
                  </TipButton>
                </div>
                {assignTo !== null && ownedByOthers > 0 && (
                  <label className="checkbox-label import-also">
                    <input
                      type="checkbox"
                      checked={reassignExisting}
                      disabled={Boolean(busy)}
                      onChange={(e) => setReassignExisting(e.target.checked)}
                    />
                    Reassign leads someone else owns ({number(ownedByOthers)})
                  </label>
                )}
              </div>
            )}
            {screenState === 'off' && (
              <label className="import-screen-option">
                <input
                  type="checkbox"
                  checked={screenOn}
                  disabled={!preview.screening.available}
                  onChange={(e) => setScreenOn(e.target.checked)}
                />
                <span>
                  <strong>Quick-screen rows against the training before importing</strong>
                  <small>
                    {preview.screening.available
                      ? 'A fast AI check of what each row says — no websites are opened. Rows that fail are not imported. You can choose to run detailed qualification after importing.'
                      : preview.screening.reason}
                  </small>
                </span>
              </label>
            )}
            {screenState !== 'running' && downloadButton}
          </>
        )}

        {result && (
          <>
            <div className="import-result">
              <CheckCircle2 size={19} />
              <strong>{result.summary}</strong>
              <ProblemList
                summary={plural(preview!.problems.length, 'row') + ' could not be imported'}
                items={preview!.problems}
              />
              {result.duplicates.length > 0 && (
                <details>
                  <summary>Companies left unchanged</summary>
                  <ul>
                    {result.duplicates.slice(0, listLimit).map((name, i) => (
                      <li key={i}>{name}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
            {downloadButton}
            {result.created_ids.length > 0 && (
              <div className="import-next">
                <Sparkles size={18} />
                <span>
                  <strong>
                    Next: run the detailed AI qualification on the{' '}
                    {plural(result.created_ids.length, 'imported lead')}
                  </strong>
                  <small>
                    It reads each company&apos;s own website and checks every rule, so it takes
                    longer and costs more than the quick screen.
                  </small>
                </span>
                <ActionWithTip id="companies.qualify_imported">
                  <button
                    className="button primary"
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => setConfirming(true)}
                  >
                    {busy ? <Spinner text={busy} /> : 'Qualify imported leads'}
                  </button>
                </ActionWithTip>
              </div>
            )}
          </>
        )}

        {busy && !result && <Spinner text={busy} />}
        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <button className="button secondary" type="button" onClick={onClose}>
            {result ? 'Done' : 'Cancel'}
          </button>
          {preview && !result && screenState === 'off' && screenOn && (
            <ActionWithTip id="companies.import_screen">
              <button
                className="button primary"
                type="button"
                disabled={Boolean(busy) || !toScreen}
                onClick={() => void screen(groups!.ready)}
              >
                Quick-screen {plural(toScreen, 'row')}
              </button>
            </ActionWithTip>
          )}
          {preview &&
            !result &&
            screenState !== 'running' &&
            !(screenState === 'off' && screenOn) && (
              <ActionWithTip id="companies.import_confirm">
                <button
                  className="button primary"
                  type="button"
                  disabled={
                    Boolean(busy) ||
                    !listName.trim() ||
                    (!chosen.length &&
                      !(onDuplicate === 'update' && groups!.duplicate.length) &&
                      !(isAdmin && assignTo !== null && reassignExisting && ownedByOthers > 0))
                  }
                  onClick={() => void importChosen()}
                >
                  {chosen.length
                    ? 'Add ' + plural(chosen.length, 'company', 'companies')
                    : onDuplicate === 'update' && groups!.duplicate.length
                      ? 'Update ' +
                        plural(groups!.duplicate.length, 'existing company', 'existing companies')
                      : isAdmin && assignTo !== null && reassignExisting && ownedByOthers > 0
                        ? 'Reassign ' +
                          plural(ownedByOthers, 'existing company', 'existing companies')
                        : 'Add ' + plural(chosen.length, 'company', 'companies')}
                </button>
              </ActionWithTip>
            )}
        </div>
      </div>
    </Modal>
  );
}

/** One group of rows: its count, what it means, its choice, and the rows with their reasons. */
function ImportGroup({
  tone,
  title,
  hint,
  rows,
  reasonOf,
  verdicts,
  checked,
  onCheck,
  children,
}: {
  tone: 'ready' | 'pass' | 'unclear' | 'rejected' | 'duplicate';
  title: string;
  hint?: string;
  rows: PreviewRow[];
  reasonOf: (row: PreviewRow) => string;
  verdicts?: Verdicts;
  checked?: boolean;
  onCheck?: (checked: boolean) => void;
  children?: ReactNode;
}) {
  const heading = (
    <>
      <strong>{title}</strong>
      <span className="import-group-count">{number(rows.length)}</span>
    </>
  );
  return (
    <section className={'import-group is-' + tone}>
      {onCheck ? (
        <label className="import-group-head">
          <input
            type="checkbox"
            checked={Boolean(checked)}
            disabled={!rows.length}
            onChange={(e) => onCheck(e.target.checked)}
          />
          {heading}
        </label>
      ) : (
        <div className="import-group-head">{heading}</div>
      )}
      {hint && <small>{hint}</small>}
      {children}
      {rows.length > 0 && (
        <details>
          <summary>Show {plural(rows.length, 'row')}</summary>
          <ul className="import-rows">
            {rows.slice(0, listLimit).map((row) => {
              const rule = verdicts?.[row.row]?.rule;
              const reason = reasonOf(row);
              return (
                <li key={row.row}>
                  <span>
                    <strong>Row {row.row}</strong> · {row.lead.name}
                    {row.derived_name && (
                      <small>
                        Name from email domain <NewBadge feature="derived-names" />
                      </small>
                    )}
                  </span>
                  {reason && <span className="import-row-reason">{reason}</span>}
                  {row.other_projects && row.other_projects.length > 0 && (
                    <small>Also in {row.other_projects.join(', ')}</small>
                  )}
                  {rule && !reason.includes(rule) && <small>Rule: {rule}</small>}
                </li>
              );
            })}
            {rows.length > listLimit && (
              <li className="muted">…and {number(rows.length - listLimit)} more.</li>
            )}
          </ul>
        </details>
      )}
    </section>
  );
}

/** Rows that cannot be imported, or that lose something on the way in, with the reason. */
function ProblemList({ summary, items }: { summary: string; items: ImportProblem[] }) {
  if (!items.length) return null;
  return (
    <details className="import-problems">
      <summary>{summary}</summary>
      <ul>
        {items.slice(0, listLimit).map((item, i) => (
          <li key={i}>
            <strong>Row {item.row}</strong>
            {item.name === '(no company)' ? '' : ' · ' + item.name} — {item.reason}
          </li>
        ))}
        {items.length > listLimit && <li>…and {number(items.length - listLimit)} more.</li>}
      </ul>
    </details>
  );
}
