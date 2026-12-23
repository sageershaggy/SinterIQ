import { useEffect, useId, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { getActionHelp } from '../shared/action-help';
import {
  companyFilterFields,
  companyFilterLimits,
  companyFilterListFields,
  fieldsWithoutNot,
  newCondition,
  type CompanyFilterDraft,
  type CompanyFilterField,
  type CompanyFilterListField,
  type CompanyFilterMatch,
  type ConditionDraft,
} from '../shared/company-filter';
import { dateAddedLabels, type LeadFacetOptions } from '../shared/lead-filters';
import {
  conditionChoices,
  conditionTitles,
  conditionValueLabel,
  type Option,
} from './companyFilterLabels';
import { ActionWithTip, TipButton } from './ui/InfoTip';

/**
 * The one AND/OR filter builder, for the Companies page, assignment rules and the daily share.
 * It edits a draft; the page turns it into a filter with filterFromDraft when it saves.
 * Its styles load from main.tsx.
 */

const typed: readonly CompanyFilterField[] = [
  'industry',
  'country',
  'city',
  'channel',
  'lane',
  'service_fit',
];
/** More than this is quicker to find by typing. */
const listed = 40;

function ValuePicker({
  name,
  field,
  values,
  options,
  stored,
  emptyLabel = 'Choose…',
  onChange,
}: {
  name: string;
  field: CompanyFilterListField;
  values: string[];
  options: LeadFacetOptions;
  stored: boolean;
  emptyLabel?: string;
  onChange: (values: string[]) => void;
}) {
  const [search, setSearch] = useState('');
  const choices = conditionChoices(field, options, stored);
  const text = (value: string) => conditionValueLabel(field, value, options);
  const all: Option[] = [
    // A value no company holds any more still shows as chosen.
    ...values
      .filter((value) => !choices.some((choice) => choice.value === value))
      .map((value) => ({ value, label: text(value) })),
    ...choices,
  ];
  const wanted = search.trim();
  const found = all.filter((choice) => choice.label.toLowerCase().includes(wanted.toLowerCase()));
  const shown = found
    .filter((choice) => values.includes(choice.value))
    .concat(found.filter((choice) => !values.includes(choice.value)))
    .slice(0, Math.max(listed, values.length));
  const canType = typed.includes(field);
  const isNew =
    canType && wanted && !all.some((choice) => choice.value.toLowerCase() === wanted.toLowerCase());
  const full = values.length >= companyFilterLimits.values;
  const toggle = (value: string) =>
    onChange(values.includes(value) ? values.filter((item) => item !== value) : [...values, value]);
  function addTyped() {
    if (!wanted || full) return;
    const known = all.find((choice) => choice.value.toLowerCase() === wanted.toLowerCase());
    const value = known?.value ?? wanted;
    if (!values.includes(value)) onChange([...values, value]);
    setSearch('');
  }
  return (
    <details className="company-filter-values">
      <summary aria-label={`${name}: ${values.map(text).join(' or ') || 'nothing chosen'}`}>
        {values.map(text).join(' or ') || emptyLabel}
      </summary>
      {(canType || all.length > listed) && (
        <div className="company-filter-search">
          <input
            type="text"
            aria-label={name + ': find or type a value'}
            placeholder={canType ? 'Find or type a value' : 'Find a value'}
            maxLength={field === 'industry' ? 200 : field === 'lane' ? 40 : field === 'service_fit' ? 80 : 120}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (canType) addTyped();
            }}
          />
          {isNew && (
            <TipButton
              tip={getActionHelp('company_filter.add_value')}
              type="button"
              className="text-button"
              disabled={full}
              onClick={addTyped}
            >
              Add “{wanted}”
            </TipButton>
          )}
        </div>
      )}
      <div className="company-filter-options" role="group" aria-label={name + ' values'}>
        {shown.map((choice) => (
          <label key={choice.value || 'blank'} title={choice.hint}>
            <input
              type="checkbox"
              checked={values.includes(choice.value)}
              disabled={full && !values.includes(choice.value)}
              onChange={() => toggle(choice.value)}
            />
            <span>
              {choice.label}
              {choice.count !== undefined && ` (${choice.count.toLocaleString()})`}
            </span>
          </label>
        ))}
        {!shown.length && !isNew && <small>No values yet.</small>}
      </div>
      {found.length > shown.length && <small>Type to see more values.</small>}
      {full && <small>That is the most one condition can hold.</small>}
    </details>
  );
}

function MatchSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: CompanyFilterMatch;
  onChange: (value: CompanyFilterMatch) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value as CompanyFilterMatch)}
    >
      <option value="any">any</option>
      <option value="all">all</option>
    </select>
  );
}

function ConditionRow({
  id,
  name,
  condition,
  options,
  stored,
  onChange,
  onRemove,
}: {
  id: string;
  name: string;
  condition: ConditionDraft;
  options: LeadFacetOptions;
  stored: boolean;
  onChange: (condition: ConditionDraft) => void;
  onRemove: () => void;
}) {
  const { field, op, values, from, to } = condition;
  const set = (patch: Partial<ConditionDraft>) => onChange({ ...condition, ...patch });
  const listField = (companyFilterListFields as readonly string[]).includes(field);
  const fields = companyFilterFields.filter((key) => !stored || key !== 'assignee');
  const ops: Array<[string, string]> =
    field === 'fit_score'
      ? [
          ['at_least', 'is at least'],
          ['at_most', 'is at most'],
          ['between', 'is between'],
        ]
      : field === 'added'
        ? [
            ['dates', 'between dates'],
            ['TODAY', dateAddedLabels.TODAY],
            ['7D', dateAddedLabels['7D']],
            ['30D', dateAddedLabels['30D']],
          ]
        : listField && !fieldsWithoutNot.includes(field)
          ? [
              ['is', 'is'],
              ['is_not', 'is not'],
            ]
          : [];
  const bound = (key: 'from' | 'to', text: string, type: 'number' | 'date') => (
    <input
      type={type}
      aria-label={`${name}: ${text}`}
      {...(type === 'number' ? { min: 0, max: 100, step: 1 } : {})}
      value={key === 'from' ? from : to}
      onChange={(event) => set({ [key]: event.target.value })}
    />
  );
  return (
    <li className="company-filter-condition">
      <select
        id={id}
        aria-label={name + ': filter by'}
        value={field}
        onChange={(event) => onChange(newCondition(event.target.value as CompanyFilterField))}
      >
        {fields.map((key) => (
          <option key={key} value={key}>
            {conditionTitles[key]}
          </option>
        ))}
      </select>
      {ops.length > 0 && (
        <select
          aria-label={name + ': comparison'}
          value={op}
          onChange={(event) => set({ op: event.target.value })}
        >
          {ops.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      )}
      <div className="company-filter-value">
        {listField && (
          <ValuePicker
            key={field}
            name={`${name}, ${conditionTitles[field]}`}
            field={field as CompanyFilterListField}
            values={values}
            options={options}
            stored={stored}
            onChange={(next) => set({ values: next })}
          />
        )}
        {field === 'fit_score' && (
          <span className="company-filter-range">
            {bound('from', op === 'between' ? 'lowest score' : 'score', 'number')}
            {op === 'between' && (
              <>
                and
                {bound('to', 'highest score', 'number')}
              </>
            )}
          </span>
        )}
        {field === 'entered' && (
          <ValuePicker
            name={name + ', stage'}
            field="lead_status"
            values={values}
            options={options}
            stored={stored}
            emptyLabel="Any stage"
            onChange={(next) => set({ values: next })}
          />
        )}
        {op === 'dates' && (
          <span className="company-filter-range">
            {bound('from', 'from date', 'date')}
            to
            {bound('to', 'to date', 'date')}
          </span>
        )}
      </div>
      <TipButton
        tip={getActionHelp('company_filter.remove_condition')}
        type="button"
        className="company-filter-remove"
        aria-label={'Remove ' + name.charAt(0).toLowerCase() + name.slice(1)}
        onClick={onRemove}
      >
        <X size={14} aria-hidden="true" />
      </TipButton>
    </li>
  );
}

export function CompanyFilterBuilder({
  title = 'Match groups',
  value,
  onChange,
  options,
  stored = false,
  disabled = false,
}: {
  title?: string;
  value: CompanyFilterDraft;
  onChange: (value: CompanyFilterDraft) => void;
  options: LeadFacetOptions;
  /** For a rule IMT runs by itself: no "Me", and no owner condition. */
  stored?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const focusNext = useRef('');
  // A new row is where the person works next. A removed one hands focus to the button beside it.
  useEffect(() => {
    if (!focusNext.current) return;
    document.getElementById(focusNext.current)?.focus();
    focusNext.current = '';
  });
  const { groups } = value;
  const setGroup = (index: number, patch: Partial<CompanyFilterDraft['groups'][number]>) =>
    onChange({
      ...value,
      groups: groups.map((group, at) => (at === index ? { ...group, ...patch } : group)),
    });
  function removeGroup(index: number) {
    focusNext.current = id + '-add-group';
    onChange({ ...value, groups: groups.filter((_, at) => at !== index) });
  }
  return (
    <fieldset className="company-filter" disabled={disabled}>
      <legend>{title}</legend>
      {groups.length > 0 && (
        <p className="company-filter-match">
          Match
          <MatchSelect
            label="How groups combine"
            value={value.match}
            onChange={(match) => onChange({ ...value, match })}
          />
          of these groups
        </p>
      )}
      {groups.map((group, index) => (
        <div
          className="company-filter-group"
          role="group"
          aria-label={'Group ' + (index + 1)}
          key={index}
        >
          <div className="company-filter-match">
            <strong>Group {index + 1}</strong>
            <span>
              Match
              <MatchSelect
                label={`How conditions in group ${index + 1} combine`}
                value={group.match}
                onChange={(match) => setGroup(index, { match })}
              />
              of these
            </span>
            <TipButton
              tip={getActionHelp('company_filter.remove_group')}
              type="button"
              className="text-button"
              aria-label={'Remove group ' + (index + 1)}
              onClick={() => removeGroup(index)}
            >
              Remove group
            </TipButton>
          </div>
          <ul>
            {group.conditions.map((condition, at) => (
              <ConditionRow
                key={at}
                id={`${id}-${index}-${at}`}
                name={`Group ${index + 1}, condition ${at + 1}`}
                condition={condition}
                options={options}
                stored={stored}
                onChange={(next) =>
                  setGroup(index, {
                    conditions: group.conditions.map((item, n) => (n === at ? next : item)),
                  })
                }
                onRemove={() => {
                  if (group.conditions.length === 1) return removeGroup(index);
                  focusNext.current = `${id}-${index}-add`;
                  setGroup(index, { conditions: group.conditions.filter((_, n) => n !== at) });
                }}
              />
            ))}
          </ul>
          <TipButton
            id={`${id}-${index}-add`}
            tip={getActionHelp('company_filter.add_condition')}
            type="button"
            className="text-button"
            disabled={group.conditions.length >= companyFilterLimits.conditions}
            onClick={() => {
              focusNext.current = `${id}-${index}-${group.conditions.length}`;
              setGroup(index, { conditions: [...group.conditions, newCondition('country')] });
            }}
          >
            <Plus size={14} aria-hidden="true" />
            Add condition
          </TipButton>
        </div>
      ))}
      <ActionWithTip id="company_filter.add_group">
        <button
          id={id + '-add-group'}
          type="button"
          className="button secondary small"
          disabled={groups.length >= companyFilterLimits.groups}
          onClick={() => {
            focusNext.current = `${id}-${groups.length}-0`;
            onChange({
              ...value,
              groups: [...groups, { match: 'all', conditions: [newCondition('country')] }],
            });
          }}
        >
          <Plus size={14} aria-hidden="true" />
          Add group
        </button>
      </ActionWithTip>
    </fieldset>
  );
}
