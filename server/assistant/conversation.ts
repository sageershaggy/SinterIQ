import { isDeepStrictEqual } from 'node:util';
import type { DB } from '../database';
import type { User } from '../../shared/types';
import { HttpError } from '../validation';
import { savedAction, statusOf, type Plan } from './actions';
import { canUndo } from './undo';
import { currentStage } from '../stages';
import { runTool, refuse, type Result, type ToolContext } from './tools';
import type { Skill } from './skills';
import {
  companyChoice,
  offerRequest,
  replyKind,
  researchTopic,
  resolveFollowup,
  template,
  threadState,
  type Choice,
  type Entity,
  type Row,
  type Template,
} from './followups';
import { redactText } from './redact';
import { toolsEnabled } from './guard';
import { planChange } from './changes';
import { readTaskRef } from './task-refs';

type Call = { name: string; arguments: string };

function argumentsOf(call: Call) {
  try {
    return JSON.parse(call.arguments) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function latestUndo(db: DB, project: number, user: User, thread: string, now: number) {
  if (!toolsEnabled(db, project, user.id).ok) return;
  const rows = db
    .prepare(
      "SELECT id,plan_json FROM assistant_actions WHERE project_id=? AND thread_id=? AND account_id=? AND status='done' AND json_extract(plan_json,'$.undo.until')>? ORDER BY settled_at DESC,message_id DESC",
    )
    .all(project, thread, user.id, now) as { id: string; plan_json: string }[];
  for (const row of rows) {
    const { undo } = JSON.parse(row.plan_json) as Plan;
    if (undo && canUndo(db, project, undo, now)) return row.id;
  }
}

export function conversation(
  db: DB,
  project: number,
  user: User,
  thread: string,
  key: string,
  now: number,
  input: string,
  answer?: Parameters<typeof resolveFollowup>[5],
  retryId?: string,
) {
  const { state, save } = threadState(db, project, user, thread, now, key);
  let retry: Template | undefined;
  if (retryId) {
    const row = savedAction(db, project, user, retryId);
    retry = (JSON.parse(row.plan_json) as Plan).replay;
    if (
      !retry ||
      retry.thread !== thread ||
      !['expired', 'failed'].includes(statusOf(row, now)) ||
      row.status === 'processing'
    )
      throw new HttpError(409, 'This proposal cannot be renewed.');
  }
  // A completed card may supply a template for "same for <another company>",
  // but a bare affirmation or retry must never repeat a settled change.
  const last = state.last_action;
  const applicable = { ...state };
  if (
    !answer &&
    !retry &&
    last &&
    replyKind(input) &&
    !['waiting', 'failed'].includes(savedAction(db, project, user, last.action_id).status)
  ) {
    delete applicable.last_action;
    if (applicable.pending_offer?.message_id === last.message_id) delete applicable.pending_offer;
  }
  const resolved = resolveFollowup(db, project, thread, applicable, input, answer, retry);
  const text = resolved.selected ?? input;
  const exact = resolved.exact;
  const manager = resolved.manager;
  const undo = resolved.undo;
  let rows: Row[] | undefined;
  let choice: Choice | undefined;
  let offer: (Template & { reason: string }) | undefined;
  let prepared: Template | undefined;
  let declined = false;
  let asked = false;
  let managerOnly = manager;
  const oldRows = state.last_results?.rows ?? [];
  const currentRows = () => rows ?? oldRows;

  function execute(ctx: ToolContext, skill: Skill, call: Call, personId: number): Result {
    const { name, arguments: raw } = call;
    if (name === 'ask_user') {
      if (choice || prepared || exact) return refuse('Only one choice at a time.');
      const output = runTool({ ...ctx, results: currentRows() }, skill, name, raw);
      choice = output.question;
      return output;
    }
    if (!name.startsWith('propose_')) {
      if (
        resolved.companyId &&
        name === 'get_company' &&
        argumentsOf(call)?.company_id &&
        argumentsOf(call).company_id !== resolved.companyId
      )
        return refuse('Use the selected company.');
      return runTool(ctx, skill, name, raw);
    }
    if (choice || resolved.restricted || (resolved.tool && name !== resolved.tool))
      return refuse('Use only the selected request.');
    if (
      user.role === 'researcher' &&
      /\breopen\b/i.test(text) &&
      (name === 'propose_reopen' || name === 'propose_stage') &&
      ctx.companyId &&
      currentStage(db, project, ctx.companyId) === 'NOT_A_FIT'
    ) {
      managerOnly = true;
      return refuse('Only a Manager can reopen a company marked Not a fit.');
    }
    const selected = resolved.rows;
    let command: string | undefined;
    if (selected?.length) {
      const kind = selected[0].kind;
      const ids = selected.map((r) => r.id);
      const args = argumentsOf(call);
      if (kind === 'company') {
        const targets = args?.company_ids ?? [args?.company_id ?? ctx.companyId];
        if (!isDeepStrictEqual(targets, ids) || args?.filter || args?.all_unassigned)
          return refuse('Choose only the selected companies.');
        ctx = { ...ctx, boundCompanies: ids };
      } else {
        const target =
          kind === 'task' && typeof args?.task_ref === 'string'
            ? readTaskRef(args.task_ref, project, user.id)
            : args?.[kind + '_id'];
        if (ids.length !== 1 || target !== ids[0]) return refuse('Use the selected record.');
        command = kind + ' ' + ids[0];
        ctx = {
          ...ctx,
          text: ctx.text + ' ' + command,
          seenIds: new Set([
            ...(ctx.seenIds ?? []),
            ...selected.flatMap((r) => (r.company_id ? [r.company_id] : [])),
          ]),
        };
      }
    }
    const output = runTool(ctx, skill, name, raw);
    if (output.plan) {
      // A Manager asking about their options for the current rejection may
      // preview reopening that company. Other factual questions stay read-only.
      const decisionOptions =
        name === 'propose_reopen' &&
        user.role === 'admin' &&
        /^what (?:can (?:I|we) do|are (?:my|our) options) (?:about|for|after) (?:this|the) (?:decision|rejection)\??$/i.test(
          text.trim(),
        ) &&
        isDeepStrictEqual(argumentsOf(call).company_ids, [ctx.companyId]);
      if (
        !decisionOptions &&
        /^\s*(?:what|who|why|which|where|when|how|show|list|explain|summari[sz]e|tell me)\b/i.test(
          text,
        ) &&
        !/\b(?:and|then)\s+(?:assign|move|prepare|give|set|reopen|log)\b/i.test(text)
      )
        return refuse('This question only asks for information.');
      prepared = {
        ...template(thread, name, argumentsOf(call), output.plan, personId, ctx.tz),
        command,
      };
    } else {
      declined = true;
      if (output.intentOnly && !offer) {
        const args = argumentsOf(call);
        const reason = args && offerRequest(name, args, text);
        // A second dry plan must pass role, schema, named targets, scope and all live record checks.
        // Never turn arbitrary provider text or a scope failure into a pending action.
        if (reason) {
          const preview = runTool({ ...ctx, operationText: ctx.text + ' ' + reason }, skill, name, raw);
          if (preview.plan)
            offer = { ...template(thread, name, args, preview.plan, personId, ctx.tz), reason };
        }
      }
    }
    return output;
  }

  // Rebuild locally. No previous arguments or free text are sent back to the engine.
  function replan(ctx: ToolContext, skill: Skill): Result {
    if (!exact) return refuse('This request is unavailable.');
    if (exact.isolated) {
      // Revalidate the private request in place. Never send draft or training
      // content through ordinary chat and never renew it against a changed stamp.
      const id = retryId ?? state.last_action?.action_id;
      if (!id) return refuse('This proposal is unavailable.');
      const row = savedAction(db, project, user, id);
      const original = JSON.parse(row.plan_json) as Plan;
      if (
        !('request' in original) ||
        !original.replay?.isolated ||
        !['failed', 'expired'].includes(statusOf(row, now)) ||
        row.status === 'processing'
      )
        return refuse('Only expired or failed proposals can be renewed.');
      try {
        const plan = planChange(ctx, original.request, original.replay.company_ids);
        if (plan.stamp !== original.stamp) return refuse('This record changed.');
        prepared = original.replay;
        return { plan, links: [], content: '{"confirmation_required":true}' };
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        return refuse('This proposal is no longer available.');
      }
    }
    const source = db
      .prepare(
        "SELECT content FROM assistant_messages WHERE project_id=? AND thread_id=? AND id=? AND author='person'",
      )
      .pluck()
      .get(project, thread, exact.source);
    if (typeof source !== 'string') return refuse('This request is unavailable.');
    const ids = exact.company_ids;
    let args = exact.args;
    if (exact.tool === 'propose_email_send') {
      const id = retryId ?? state.last_action?.action_id;
      if (!id) return refuse('This proposal is unavailable.');
      const row = savedAction(db, project, user, id);
      const plan = JSON.parse(row.plan_json) as Plan;
      if (
        !('request' in plan) ||
        plan.request.kind !== 'email_send' ||
        !['failed', 'expired'].includes(statusOf(row, now))
      )
        return refuse('This email proposal cannot be renewed.');
      args = { ...args, subject: plan.request.subject, body: plan.request.body };
    }
    const reason = state.pending_offer?.tool === exact.tool ? state.pending_offer.reason : '';
    const command = exact.command ?? reason;
    const output = runTool(
      {
        ...ctx,
        companyId: ids[0] ?? null,
        seenIds: new Set(ids),
        foundIds: new Set(),
        tz: exact.tz,
        boundCompanies: exact.args.all_unassigned || exact.args.filter ? undefined : ids,
        text: command ? source + ' ' + command : source,
      },
      skill,
      exact.tool,
      JSON.stringify(args),
    );
    if (!output.plan) return output;
    const next = template(thread, exact.tool, exact.args, output.plan, exact.source, exact.tz);
    if (
      !isDeepStrictEqual(next.company_ids, ids) ||
      !isDeepStrictEqual(next.task_ids, exact.task_ids)
    )
      return refuse('The selected records changed or are no longer available.');
    prepared = { ...next, command };
    return output;
  }

  function record(name: string, result: Result, safe: string) {
    if (choice || name.startsWith('propose_') || name === 'ask_user') return;
    const data = JSON.parse(safe);
    if (!data || data.error) return;
    // Only top-level, projected records returned by the dispatcher. No traversal of quoted text.
    let entities: Entity[] | undefined = result.entities;
    if (name === 'find_companies' || name === 'get_company' || name === 'get_pipeline') {
      const items =
        name === 'find_companies' ? data.companies : name === 'get_company' ? [data] : data.stalled;
      if (Array.isArray(items))
        entities = items
          .filter((r) => result.links.some((l) => l.company_id === r.id))
          .map((r) => ({
            kind: 'company',
            id: r.id,
            label: r.name,
            ...(typeof r.fit_score === 'number' && { fit_score: r.fit_score }),
          }));
    }
    if (
      (name === 'get_campaign_results' || name === 'get_sequence_results') &&
      Array.isArray(data.results)
    ) {
      entities = data.results.map((r: { id: number; name: string }) => ({
        kind: name === 'get_campaign_results' ? 'campaign' : 'sequence',
        id: r.id,
        label: r.name,
      }));
    }
    if (name === 'get_my_day' && Array.isArray(data.items))
      entities = data.items.flatMap((item: { first_company?: { id: number; name: string } }) =>
        item.first_company
          ? [{ kind: 'company', id: item.first_company.id, label: item.first_company.name }]
          : [],
      );
    if (entities)
      rows = entities
        .slice(0, 50)
        .map((r, i) => ({ ...r, label: redactText(r.label), ordinal: i + 1 }));
  }

  function finish(content: string, plan: Plan | undefined) {
    if (managerOnly)
      return 'Only a Manager can reopen a company marked Not a fit. Ask a Manager to reopen it from the company page.';
    if (undo) return content;
    if (plan && prepared) {
      plan.replay = prepared;
      asked = /\b(?:shall I|should I|would you like|do you want|can I)\b.*\?/i.test(content);
      if (exact || /please (?:say|send|type|repeat)|retype/i.test(content))
        return 'Review the new proposal below. Press Confirm to continue.';
    }
    if (!plan) {
      if (exact)
        return 'I couldn’t prepare this proposal. Check that the selected records are still available.';
      const list = currentRows();
      if (
        !choice &&
        list.length >= 3 &&
        list.every((r) => r.kind === 'company') &&
        (researchTopic(text) ||
          state.topic?.kind === 'research' ||
          offer ||
          /\b(?:assign|research|archive|enrol|reopen|fill)\b.*\?/i.test(content))
      )
        choice = companyChoice(list, 'Which companies should I use?');
      if (choice) return choice.question;
      if (offer) return 'I can prepare a proposal for you to review.';
      if (
        /retype|please (?:say|type|repeat)|send [“\"]|current message/i.test(content) ||
        (declined && /IMT says|operation|intent|propose_|ask again|type exactly/i.test(content))
      )
        return 'I couldn’t prepare that change. Check the selected records and your access.';
    }
    return content;
  }
  function rememberIsolated(plan: Plan, source: number, tz: string, skill: string) {
    delete state.last_results;
    prepared = { ...template(thread, skill, {}, plan, source, tz), isolated: true };
    plan.replay = prepared;
  }
  function persist(message_id: number, source: number, action_id?: string) {
    const stamp = { message_id, created_at: now };
    if (rows) {
      state.last_results = { ...stamp, rows };
      if (!action_id && !exact) delete state.last_action;
    } else if (
      exact &&
      state.last_results &&
      exact.company_ids.every((id) => oldRows.some((r) => r.id === id))
    )
      state.last_results = { ...stamp, rows: oldRows };
    if (/^(no|cancel|never mind)\b/i.test(text)) {
      delete state.last_action;
      delete state.topic;
    }
    if (managerOnly) state.topic = { ...stamp, source, kind: 'manager' };
    else if (!resolved.restricted && !answer && researchTopic(text) && user.role !== 'sales')
      state.topic = { ...stamp, source, kind: 'research' };
    if (action_id && prepared) {
      state.last_action = { ...prepared, ...stamp, action_id };
      if (asked) state.pending_offer = { ...prepared, ...stamp, reason: 'Review this proposal' };
      else delete state.pending_offer;
      delete state.topic;
    } else if (offer) state.pending_offer = { ...offer, ...stamp };
    else if (rows || /^(no|cancel|never mind)/i.test(text)) delete state.pending_offer;
    if (choice && !action_id) state.pending_question = { ...stamp, choice };
    else delete state.pending_question;
    save();
  }
  return {
    resolved,
    text,
    exact,
    execute,
    replan,
    record,
    finish,
    rememberIsolated,
    persist,
    get rows() {
      return rows;
    },
    get choice() {
      return choice;
    },
  };
}
