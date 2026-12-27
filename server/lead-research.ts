import { providerPrivacy } from './email-projection';
import { eraseScheduledContact } from './send-later-schema';
import { eraseSitePhone } from './website-details';
import { eraseWebsiteEmails, websiteEmails } from './website-emails';
import { meteredGenerate } from './ai-cost';
import { pendingWebsiteMove } from './website-moves';
import { companyLanding, createGuardedCompanyFetch, type RobotsRequestFn } from './dna-sources';
import type { Express } from 'express';
import { z } from 'zod';
import { audit, nameKey as companyNameKey, now, websiteKey, type DB } from './database';
import { isPrivateContactField, seesHiddenContacts, stageOpen } from './contact-privacy';
import { withoutContacts } from './company-activity';
import { currentStage } from './stages';
import { provesCompanyLocation, sameCountry } from './country-proof.mjs';
import { researchMissing, researchableFields, safeWebsiteUrl, weakLocationProof, type ResearchTraining } from './enrich';
import { researchSummaryTitle, type GenerationConfig, type Generate, type ResearchContext } from './ai';
import { checkedUrl, fetchWebsite, type WebsitePage } from './network';
import type { CrawledPage } from './crawl';
import type { ResearchSearch } from './research-settings';
import { storedListData } from './import';
import { HttpError, leadSchema, positiveId } from './validation';
import { checkEmail, checkPhone, emailDomain, type ContactCheck } from '../shared/contact-check';
import { mailDomains, type MailDomain } from './mail-domain';
import { recordResearchPass } from './research-log';
import { stopContactSequences } from './funnels';
import { outreachAddresses, type OutreachAddresses } from './outreach-address';
import { currentOrigin, leadFieldHistory, recordFieldChanges } from './field-history';
import {
  conflictFields,
  type ConflictField,
  type Evidence,
  type Lead,
  type Project,
  type ResearchOutcome,
  type ResearchableField,
  type TrainingSnapshot,
  type User,
} from '../shared/types';
import {
  buildContactFieldSources,
  BUYING_ROLES,
  classifyRole,
  parseContactFieldSources,
  rolesSought,
  type BuyingRole,
  type ContactSourceKind,
  type FieldCitation,
  type LeadContact,
  type QualificationResearch,
  type ResearchFact,
  type ResearchProfile,
  type ResearchRunSummary,
} from '../shared/research';
import { contactsErased, eraseCompanyEmail } from './contact-owner';
import { recordExtensionCapture } from './extension-usage';
import { hasWhatsAppConsentsForContact } from './whatsapp';
import { WHATSAPP_REMAINS_NOTICE } from '../shared/whatsapp';

export { researchSummaryTitle };

/** Comparison form for a person's name, so one person found twice is listed once. */
const nameKey = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const blank = (lead: Lead) =>
  researchableFields.filter((field) => !String(lead[field] ?? '').trim()) as ResearchableField[];

/**
 * Lead research as the application runs it: the pass in server/enrich.ts, the gap-only write
 * of what it proved, the people it found, and the research log. Used by the manual "Research
 * missing details" action and by qualification, which researches a record before judging it.
 */
/**
 * What is known about an address, in a sentence kept with the contact. Three separate facts, each
 * worth a researcher's attention: whether it is the company's own domain (the best sign short of
 * writing that this is the right person at the right company), and whether that domain can
 * receive mail at all. Nothing here has written to the address, and the note never pretends it.
 */
function addressNote(email: string, check: ContactCheck, mail: Map<string, MailDomain>) {
  if (!email || !check.ok) return '';
  const own = check.ownDomain
    ? ' The address is on the company’s own domain.'
    : ' The address is not on the company’s own domain.';
  const status = mail.get(emailDomain(email));
  const deliverable =
    status === 'mx'
      ? ' Its domain publishes a mail server.'
      : status === 'none'
        ? ' Its domain publishes no mail server, so mail to it cannot be delivered.'
        : '';
  return own + deliverable;
}

export function createLeadResearch(deps: {
  db: DB;
  getProject: (db: DB, id: number, user?: User) => Project;
  generate: Generate;
  fetchPage?: typeof fetchWebsite;
  fetchText?: (url: string) => Promise<string>;
  robotsRequest?: RobotsRequestFn;
  /** Web search for this pass, read when it starts (the key or the setting may have changed). */
  search?: (context: { projectId: number; actor?: string }) => ResearchSearch;
}) {
  const { db } = deps;

  /** The rules qualification will apply: the published version, or the draft before one. */
  function trainingFor(project: Project): ResearchTraining {
    const row = project.active_version
      ? (db
          .prepare('SELECT snapshot_json FROM training_versions WHERE project_id=? AND version=?')
          .get(project.id, project.active_version) as { snapshot_json: string } | undefined)
      : undefined;
    const rubric = row
      ? (JSON.parse(row.snapshot_json) as TrainingSnapshot).rubric
      : project.rubric;
    return {
      summary: rubric.summary,
      criteria: rubric.criteria,
      exclusions: rubric.exclusions,
      categories: rubric.categories ?? [],
    };
  }
  function readLead(projectId: number, leadId: number) {
    const row = db
      .prepare('SELECT * FROM leads WHERE id=? AND project_id=?')
      .get(leadId, projectId) as Lead | undefined;
    if (!row) throw new HttpError(404, 'Lead not found in this project.');
    return row;
  }
  function runs(projectId: number, leadId: number, limit = 20): ResearchRunSummary[] {
    return (
      db
        .prepare(
          'SELECT * FROM lead_research_runs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT ?',
        )
        .all(projectId, leadId, limit) as Array<Record<string, unknown>>
    ).map(({ summary_json, project_id: _p, lead_id: _l, ...row }) => ({
      ...(JSON.parse(String(summary_json)) as Omit<
        ResearchRunSummary,
        'id' | 'origin' | 'lead_revision' | 'result_revision' | 'created_at' | 'created_by'
      >),
      ...(row as Pick<
        ResearchRunSummary,
        'id' | 'origin' | 'lead_revision' | 'result_revision' | 'created_at' | 'created_by'
      >),
    }));
  }
  /** The pass that already ran on exactly this revision of the record, if one did. */
  function researchedAt(projectId: number, leadId: number, revision: number) {
    const row = db
      .prepare(
        'SELECT id FROM lead_research_runs WHERE project_id=? AND lead_id=? AND result_revision=? ORDER BY id DESC LIMIT 1',
      )
      .get(projectId, leadId, revision) as { id: number } | undefined;
    return row ? runs(projectId, leadId, 50).find((run) => run.id === row.id) : undefined;
  }

  /**
   * One research pass, written back the way a person's edit would be: inside a transaction
   * against a freshly read lead, only into blanks, through the lead form's own validators, with
   * the revision moved and the review cleared. The people found are added alongside, never in
   * place of, the record's own contact.
   */
  async function run(options: {
    project: Project;
    lead: Lead;
    actor: string;
    origin: 'manual' | 'qualification';
    dnaCollected?: boolean;
    fetchPage?: (url: string) => Promise<WebsitePage>;
    config: GenerationConfig;
    generate?: Generate;
    /** Receives the pages read, for a qualification that follows straight away. */
    onPages?: (pages: CrawledPage[]) => void;
    beforeWrite?: (current: Lead) => void;
    onApplied?: (stamp: string) => void;
  }) {
    const { project, lead, actor, origin, config } = options;
    let guarded: ReturnType<typeof createGuardedCompanyFetch> | undefined;
    const readPage = async (url: string) => {
      if (!lead.website) return (deps.fetchPage ?? fetchWebsite)(url, { includeHtml: true });
      guarded ??= createGuardedCompanyFetch(lead.website, {
        fetchWebsite: deps.fetchPage,
        fetchText: deps.fetchText,
        robotsRequest: deps.robotsRequest,
        skipSavedHostRobots: true,
        includeHtml: true,
        maxBytes: 1_000_000,
        landing: companyLanding(db, lead, actor, () => {
          Object.assign(lead, readLead(project.id, lead.id));
        }),
      });
      return (await guarded).fetchPage(url);
    };
    const searching = deps.search?.({ projectId: project.id, actor }) ?? { off: '' };
    const outcome: ResearchOutcome = await researchMissing({
      lead,
      contactsErased: contactsErased(db, lead.id),
      privacy: providerPrivacy(db, lead),
      derivedName: currentOrigin(db, project.id, lead.id, 'name', lead.name) === 'import',
      config,
      generate:
        options.generate ??
        meteredGenerate(db, deps.generate, {
          op: 'research',
          projectId: project.id,
          leadId: lead.id,
          actor,
          feature: 'research',
        }),
      fetchPage: options.dnaCollected
        ? async () => { throw new HttpError(422, 'No stored website evidence.'); }
        : options.fetchPage ?? readPage,
      training: trainingFor(project),
      search: searching.search,
      searchOff: searching.off,
      onPages: options.onPages,
      reuseStored: { db, projectId: project.id, leadId: lead.id, companySite: true },
    });
    const applied: ResearchableField[] = [];
    const replaced: string[] = [];
    let contactsAdded = 0;
    const fieldSchemas = leadSchema.shape as Record<string, z.ZodTypeAny>;
    /*
     * Can the addresses found actually receive mail? One DNS question per distinct domain, asked
     * here because the write below is a single synchronous transaction, and asked for all of them
     * at once so a lead costs one short wait however many people were found. A domain that
     * publishes no mail server cannot be written to whoever it names; a lookup that fails tells
     * us nothing and says so. Nothing is dropped on this answer — it is recorded with the contact.
     */
    const mail = await mailDomains(
      (outcome.contacts || []).map((contact) => emailDomain(contact.email)).filter(Boolean),
    );
    db.transaction(() => {
      // Re-read inside the transaction. The pass spends real time on the network, and
      // someone may have typed the very value we are about to write: research fills gaps,
      // it never overwrites what a person entered.
      const current = readLead(project.id, lead.id);
      // Even after a qualification timeout, never clear a review saved during this pass.
      options.beforeWrite?.(current);
      // Asked again here: they may have been erased while the pages were being read.
      if (contactsErased(db, lead.id)) {
        const company = ({ field }: { field: string }) => !field.startsWith('contact_');
        outcome.proposals = outcome.proposals.filter(company);
        outcome.refused = outcome.refused.filter(company);
        outcome.contacts = [];
        if (origin === 'manual')
          outcome.notes.unshift(
            'No contacts were looked for: someone erased the contacts of this company, so research does not add people here again. You can still add a contact yourself.',
          );
      }
      const site = outcome.proposals.find((proposal) => proposal.field === 'website');
      const clash = site
        ? (db
            .prepare(
              "SELECT name FROM leads WHERE project_id=? AND id<>? AND website_key=? AND website_key<>''",
            )
            .get(project.id, lead.id, websiteKey(site.value)) as { name: string } | undefined)
        : undefined;
      if (clash) {
        // The site belongs to another lead here, so this record is most likely a duplicate
        // of that one. Nothing read from that page is written, not merely the address.
        for (const proposal of outcome.proposals)
          outcome.refused.push({
            field: proposal.field,
            value: proposal.value,
            reason:
              'That website already belongs to ' +
              clash.name +
              ' in this project, so this lead may be a duplicate of it. Nothing was saved.',
          });
        if (outcome.contacts?.length)
          outcome.notes.push(
            'The people named on that website were not saved either, for the same reason.',
          );
        // Nor is anything it says kept for the qualification: it describes the other lead.
        outcome.facts = [];
        outcome.opportunities = [];
      } else {
        for (const proposal of outcome.proposals) {
          // The column name comes from this closed list, never from the response.
          if (!researchableFields.includes(proposal.field)) continue;
          const previous = String(current[proposal.field] ?? '');
          if (proposal.field === 'name') {
            const duplicateName = db
              .prepare('SELECT 1 FROM leads WHERE project_id=? AND id<>? AND name_key=?')
              .get(project.id, lead.id, companyNameKey(proposal.value));
            if (
              previous !== lead.name ||
              currentOrigin(db, project.id, lead.id, 'name', previous) !== 'import' ||
              (current.website !== lead.website &&
                websiteKey(String(current.website)) !== websiteKey(proposal.source_url)) ||
              duplicateName ||
              previous === proposal.value
            ) {
              outcome.refused.push({
                field: 'name',
                value: proposal.value,
                reason:
                  'The company name stayed as recorded because it changed, already matches, or would duplicate another lead.',
              });
              continue;
            }
          } else if (previous.trim()) {
            // Filled while the pass ran (it researches blanks only). Research wins over imported
            // data, never over a person: a company detail the import wrote (or earlier research)
            // is replaced by what the site states; one a person typed, or one nothing recorded
            // the origin of, is left alone. A website or a contact is never replaced.
            const detail = (conflictFields as readonly string[]).includes(proposal.field)
              ? (proposal.field as ConflictField)
              : null;
            const origin = detail && currentOrigin(db, project.id, lead.id, detail, previous);
            const held =
              previous.trim().toLowerCase() === proposal.value.trim().toLowerCase() ||
              (proposal.field === 'country' && sameCountry(previous, proposal.value));
            if (held || (origin !== 'import' && origin !== 'research')) {
              outcome.refused.push({
                field: proposal.field,
                value: proposal.value,
                reason: held
                  ? 'The record already holds this value.'
                  : origin === 'person'
                    ? 'A person entered this value, so research left it alone.'
                    : 'This was filled in while the research was running, so it was left alone.',
              });
              continue;
            }
          }
          // Blank or filled, a location needs the same proof.
          if (
            (proposal.field === 'country' || proposal.field === 'city') &&
            !provesCompanyLocation(proposal.field, proposal.value, proposal.evidence)
          ) {
            outcome.refused.push({
              field: proposal.field,
              value: proposal.value,
              reason: weakLocationProof(proposal.field),
            });
            continue;
          }
          // The same validator the edit form uses, so research can never write a value a
          // person could not have typed, and the lead stays saveable afterwards.
          const parsed = fieldSchemas[proposal.field]?.safeParse(proposal.value);
          if (!parsed?.success) {
            outcome.refused.push({
              field: proposal.field,
              value: proposal.value,
              reason: 'The lead form would not accept that value, so it was not saved.',
            });
            continue;
          }
          const value = parsed.data as string;
          if (proposal.field === 'name')
            db.prepare('UPDATE leads SET name=?,name_key=? WHERE id=? AND project_id=?').run(
              value,
              companyNameKey(value),
              lead.id,
              project.id,
            );
          else if (proposal.field === 'website')
            db.prepare('UPDATE leads SET website=?,website_key=? WHERE id=? AND project_id=?').run(
              value,
              websiteKey(value),
              lead.id,
              project.id,
            );
          else
            db.prepare('UPDATE leads SET ' + proposal.field + '=? WHERE id=? AND project_id=?').run(
              value,
              lead.id,
              project.id,
            );
          current[proposal.field] = value;
          // Keep the provenance with the value, not only in this response.
          db.prepare(
            `INSERT INTO lead_research_citations
              (project_id,lead_id,field,value,evidence,source_url,created_at,created_by)
            VALUES (?,?,?,?,?,?,?,?)`,
          ).run(
            project.id,
            lead.id,
            proposal.field,
            value,
            proposal.evidence,
            proposal.source_url,
            now(),
            actor,
          );
          // And the value it replaced, so an imported value research overwrote stays on record.
          recordFieldChanges(db, {
            projectId: project.id,
            leadId: lead.id,
            before: { [proposal.field]: previous },
            after: { [proposal.field]: value },
            origin: 'research',
            actor,
            evidence: proposal.evidence,
            sourceUrl: proposal.source_url,
          });
          if (previous.trim()) replaced.push(proposal.field + ' (was "' + previous + '")');
          applied.push(proposal.field);
        }
        // People are kept only from the site that is now this lead's own website, so a page
        // that was read but not accepted as the company's never contributes a person.
        const onRecordSite =
          websiteKey(String(current.website || '')) !== '' &&
          websiteKey(String(current.website)) === websiteKey(outcome.website);
        if (onRecordSite)
          for (const contact of outcome.contacts || []) {
            /*
             * The address and the number are checked before either is stored. Both are read out
             * of a page's running text, where a file name, a placeholder or a year sits as
             * happily as a contact does; one that cannot be an address or a number is dropped
             * and the reason said, rather than kept and found out by whoever writes to it.
             * An address on the company's own domain is noted as such: short of writing to it,
             * that is the best evidence there is that this is the right person at this company.
             */
            const site = String(current.website || outcome.website || '');
            const email = checkEmail(contact.email, site);
            const phone = checkPhone(contact.phone);
            const dropped: string[] = [];
            if (!email.ok) dropped.push('email (' + email.reason + ')');
            if (!phone.ok) dropped.push('phone (' + phone.reason + ')');
            if (dropped.length)
              outcome.notes.push('Not kept for a contact: ' + dropped.join('; ') + '.');
            const keptEmail = email.ok ? contact.email : '';
            const keptPhone = phone.ok ? contact.phone : '';
            const fieldSourcesJson = JSON.stringify(
              buildContactFieldSources(
                {
                  name: contact.name,
                  role: contact.role,
                  email: keptEmail,
                  phone: keptPhone,
                  profile_url: contact.profile_url,
                  source_url: contact.source_url,
                },
                'website',
              ),
            );
            const inserted = db
              .prepare(
                `INSERT OR IGNORE INTO lead_contacts
                  (project_id,lead_id,name,name_key,role,role_category,email,phone,profile_url,source_url,source_kind,field_sources_json,evidence,created_at,created_by)
                VALUES (?,?,?,?,?,?,?,?,?,?,'website',?,?,?,?)`,
              )
              .run(
                project.id,
                lead.id,
                contact.name,
                nameKey(contact.name),
                contact.role,
                contact.role_category,
                keptEmail,
                keptPhone,
                contact.profile_url,
                contact.source_url,
                fieldSourcesJson,
                contact.evidence + addressNote(contact.email, email, mail),
                now(),
                actor,
              );
            contactsAdded += inserted.changes;
          }
        if (applied.length) {
          const stamp = now();
          db.prepare(
            'UPDATE leads SET revision=revision+1,reviewed=0,updated_at=? WHERE id=? AND project_id=?',
          ).run(stamp, lead.id, project.id);
          options.onApplied?.(stamp);
          audit(
            db,
            project.id,
            actor,
            'lead.researched',
            'Filled ' +
              applied.join(', ') +
              ' for ' +
              lead.name +
              ' from ' +
              outcome.website +
              '.' +
              // Company details only (never a contact), so the old value may sit here.
              (replaced.length ? ' Imported value replaced: ' + replaced.join(', ') + '.' : ''),
          );
        }
        // Counted, not named: the audit log is not a place to copy personal data into.
        if (contactsAdded)
          audit(
            db,
            project.id,
            actor,
            'lead.contacts_found',
            contactsAdded +
              (contactsAdded === 1 ? ' person' : ' people') +
              ' found on the website of ' +
              lead.name +
              '.',
          );
      }
      const after = db
        .prepare('SELECT revision FROM leads WHERE id=? AND project_id=?')
        .get(lead.id, project.id) as { revision: number };
      // If someone edited the record while the pass ran, this pass did not see that version,
      // so it must not count as research of it.
      const clean = Number(current.revision) === lead.revision;
      db.prepare(
        `INSERT INTO lead_research_runs
          (project_id,lead_id,origin,lead_revision,result_revision,summary_json,created_at,created_by)
        VALUES (?,?,?,?,?,?,?,?)`,
      ).run(
        project.id,
        lead.id,
        origin,
        lead.revision,
        clean ? after.revision : 0,
        JSON.stringify({
          website: outcome.website,
          discovered: outcome.discovered,
          tried: outcome.tried,
          pages: outcome.pages || [],
          applied,
          // Reasons only: a refused value may be a personal detail that was never proven.
          refused: outcome.refused.map(({ field, reason }) => ({ field, reason })),
          // The pass's own checks; the model's free-text remarks are not kept.
          notes: outcome.notes.filter((note) => !note.startsWith('Reported while reading')),
          contacts_added: contactsAdded,
          facts: outcome.facts || [],
          opportunities: outcome.opportunities || [],
          searches: outcome.searches || [],
          pages_read: outcome.pages_read || [],
          ...(outcome.person_record ? { person_record: true } : {}),
        }),
        now(),
        actor,
      );
    })();
    // The Research history log and its "research completed" update (server/research-log.ts).
    recordResearchPass(db, project.id, lead, actor, outcome, applied, origin);
    return { ...outcome, applied, contacts_added: contactsAdded };
  }

  /** A short account of a pass for the qualification that follows it. */
  function summarize(
    pass: Pick<
      ResearchRunSummary,
      | 'website'
      | 'discovered'
      | 'applied'
      | 'contacts_added'
      | 'tried'
      | 'notes'
      | 'searches'
      | 'opportunities'
      | 'person_record'
    >,
    ran: boolean,
    origin: 'manual' | 'qualification',
  ): QualificationResearch {
    const checked = [
      ...(pass.tried.length ? ['Candidate websites checked: ' + pass.tried.join(', ') + '.'] : []),
      ...(pass.searches || []).map(
        (search) =>
          'Searched the web for “' +
          search.query +
          '”: ' +
          (search.error
            ? 'the search failed.'
            : search.verified
              ? search.verified + ' verified.'
              : search.results.length
                ? search.results.length + ' result(s), none verified.'
                : 'no results.'),
      ),
      // Older passes named the contact when a channel failed validation.
      ...pass.notes.filter((note) => !note.startsWith('Not kept for ')),
    ].slice(0, 10);
    return {
      ran,
      origin,
      website: pass.website,
      website_found: Boolean(pass.website),
      filled: pass.applied,
      contacts_added: pass.contacts_added,
      checked,
      searches: pass.searches || [],
      opportunities: pass.opportunities?.length || 0,
      ...(pass.person_record ? { person_record: true } : {}),
    };
  }

  /**
   * Research before judging. A record with blank fields is researched first, once per revision:
   * a pass that already ran on this exact version of the record is reused rather than repeated,
   * because it would read the same pages and find the same things. That includes the revision
   * the pass itself created by filling a field (lead_research_runs.result_revision), so a new
   * qualification run or job never starts the same research over.
   */
  async function beforeQualification(options: {
    beforeWrite: (current: Lead) => void;
    dnaCollected?: boolean;
    fetchPage?: (url: string) => Promise<WebsitePage>;
    project: Project;
    lead: Lead;
    actor: string;
    config: GenerationConfig;
    generate: Generate;
  }): Promise<{
    research: QualificationResearch | null;
    appliedAt?: string;
    facts: ResearchFact[];
    opportunities: ResearchFact[];
    /** The company pages this pass read just now, when it ran. */
    pages: CrawledPage[];
  }> {
    const { project, lead } = options;
    const previous = researchedAt(project.id, lead.id, lead.revision);
    if (previous)
      return {
        research: summarize(previous, false, previous.origin),
        facts: previous.facts,
        opportunities: previous.opportunities || [],
        pages: [],
      };
    if (
      !blank(lead).some(
        (field) => !field.startsWith('contact_') || !contactsErased(db, lead.id),
      ) &&
      currentOrigin(db, project.id, lead.id, 'name', lead.name) !== 'import'
    )
      return { research: null, facts: [], opportunities: [], pages: [] };
    // Hybrid optimization: leads imported from Google Places in Website Design (No-Website) mode
    // already confirmed they have no website presence. Skip redundant web searches when
    // weak_site_opportunity is enabled so Qualification scores the opportunity directly.
    if (
      !lead.website.trim() &&
      project.weak_site_opportunity &&
      storedListData(lead.list_data)['Website presence'] === 'Confirmed no website (Google Places)'
    ) {
      return { research: null, facts: [], opportunities: [], pages: [] };
    }
    let pages: CrawledPage[] = [];
    let appliedAt: string | undefined;
    const outcome = await run({
      onApplied: (stamp) => { appliedAt = stamp; },
      ...options,
      origin: 'qualification',
      onPages: (read) => (pages = read),
    });
    return {
      appliedAt,
      research: summarize(
        {
          website: outcome.website,
          discovered: outcome.discovered,
          applied: outcome.applied,
          contacts_added: outcome.contacts_added,
          tried: outcome.tried,
          notes: outcome.notes.filter((note) => !note.startsWith('Reported while reading')),
          searches: outcome.searches,
          opportunities: outcome.opportunities,
          person_record: outcome.person_record,
        },
        true,
        'qualification',
      ),
      facts: outcome.facts || [],
      opportunities: outcome.opportunities || [],
      pages,
    };
  }

  /**
   * What research did, in one sentence, for a lead it could not find anything for: the blocker
   * "Not enough found to judge" says what was searched, so nobody has to wonder whether anyone
   * looked.
   */
  function searchedSummary(research: QualificationResearch | null) {
    if (!research) return 'no research could be run and the record has no website or list data.';
    const parts: string[] = [];
    for (const search of research.searches || [])
      parts.push(
        'searched the web for “' +
          search.query +
          '”' +
          (search.error ? ' (the search failed)' : search.results.length ? '' : ' (no results)'),
      );
    const tried = research.checked.find((line) => line.startsWith('Candidate websites checked:'));
    if (tried) parts.push(tried.replace(/^Candidate websites checked: /, 'checked ').replace(/\.$/, ''));
    if (!(research.searches || []).length) {
      const off = research.checked.find((line) => /web search/i.test(line));
      parts.push(off ? off.replace(/\.$/, '').toLowerCase() : 'no web search was run');
    }
    return (
      'no company website could be verified and there is no list data. Research ' +
      (research.ran ? '' : '(already run on this version of the record) ') +
      parts.join('; ') +
      '.'
    ).slice(0, 600);
  }

  /** The research citations behind the values the record holds now, newest first. */
  function citations(projectId: number, lead: Lead): FieldCitation[] {
    const rows = db
      .prepare(
        'SELECT field,value,evidence,source_url,source_kind,created_at,created_by FROM lead_research_citations WHERE project_id=? AND lead_id=? ORDER BY id DESC',
      )
      .all(projectId, lead.id) as FieldCitation[];
    const seen = new Set<string>();
    return rows.filter((row) => {
      if (seen.has(row.field)) return false;
      seen.add(row.field);
      return String(lead[row.field] ?? '').trim() === row.value;
    });
  }

  /**
   * What the evaluation is told about where each detail came from, and one evidence item that
   * carries the research findings with their sentences. That item is website evidence: every
   * line in it is a quote checked against a page of the company's own site.
   */
  function qualificationContext(
    project: Project,
    lead: Lead,
    research: QualificationResearch | null,
    facts: ResearchFact[],
    nextId: string,
    opportunities: ResearchFact[] = [],
  ): {
    origin: Record<string, 'record' | 'research'>;
    evidence: Evidence | null;
    context: ResearchContext | undefined;
    recordOnly: Record<string, string>;
  } {
    const cited = citations(project.id, lead).filter((item) => item.source_kind !== 'google_places');
    const origin: Record<string, 'record' | 'research'> = {};
    const recordOnly: Record<string, string> = {};
    for (const field of researchableFields) {
      const value = String(lead[field] ?? '').trim();
      if (!value) continue;
      const fromResearch = cited.some((item) => item.field === field);
      origin[field] = fromResearch ? 'research' : 'record';
      if (!fromResearch && !field.startsWith('contact_'))
        recordOnly[field] = field === 'website' ? safeWebsiteUrl(value) : value;
    }
    // Opportunity first: the evaluation looks for what the project could do for the company
    // before it weighs an exclusion, and these are the company's own words about it.
    const companyCitations = cited.filter(
      (item) => !item.field.startsWith('contact_') && !isPrivateContactField(item.field),
    );
    const lines = [
      ...opportunities.map(
        (item) => 'Opportunity (' + item.rule + '): “' + item.quote + '” (' + safeWebsiteUrl(item.source_url) + ')',
      ),
      ...companyCitations.map(
        (item) =>
          item.field +
          ': ' +
          (item.field === 'website' ? safeWebsiteUrl(item.value) : item.value) +
          (item.evidence ? ' — “' + item.evidence + '”' : ' — verified as the company’s own site') +
          ' (' +
          safeWebsiteUrl(item.source_url) +
          ')',
      ),
      ...facts.map(
        (fact) => 'On "' + fact.rule + '": “' + fact.quote + '” (' + safeWebsiteUrl(fact.source_url) + ')',
      ),
    ];
    const url =
      lead.website ||
      companyCitations[0]?.source_url ||
      opportunities[0]?.source_url ||
      facts[0]?.source_url ||
      '';
    return {
      origin,
      recordOnly,
      evidence:
        lines.length && url
          ? {
              id: nextId,
              kind: 'website',
              title: researchSummaryTitle,
              url,
              content: lines.join('\n').slice(0, 8000),
              captured_at: now(),
            }
          : null,
      context: research
        ? {
            ran: research.ran,
            website_found: research.website_found,
            filled: research.filled,
            checked: research.checked,
            opportunities_found: opportunities.length,
            ...(research.person_record ? { record_names_person: true } : {}),
          }
        : undefined,
    };
  }

  /** Only people as well placed as the first choice are ticked with them. */
  function contactOutreach({ usable, target }: OutreachAddresses, email: string) {
    const address = usable.find((item) => item.email.toLowerCase() === email.trim().toLowerCase());
    return {
      default:
        !!target?.contact_id &&
        !!address &&
        address.rank !== 2 &&
        address.confirmed && address.rank < 4,
      note: address && address.rank >= 4 ? address.source_label : '',
    };
  }

  function contactsOf(project: Project, leadId: number, sees = false): LeadContact[] {
    const training = trainingFor(project);
    const sought = rolesSought([training.summary, ...training.criteria]);
    const closed = !stageOpen(currentStage(db, project.id, leadId)), locked = closed && !sees;
    const outreach = closed ? null : outreachAddresses(db, readLead(project.id, leadId));
    return (
      db
        .prepare(
          'SELECT id,project_id,lead_id,name,role,role_category,buying_role,email,phone,profile_url,source_url,source_kind,field_sources_json,evidence,created_at,created_by FROM lead_contacts WHERE project_id=? AND lead_id=? ORDER BY id',
        )
        .all(project.id, leadId) as Array<LeadContact & { field_sources_json?: string }>
    )
      .map(({ field_sources_json, ...contact }) => {
        const has_email = Boolean(contact.email?.trim());
        const has_phone = Boolean(contact.phone?.trim());
        const sourceKind: ContactSourceKind = contact.source_kind ?? 'website';
        const field_sources = parseContactFieldSources(
          field_sources_json,
          {
            name: contact.name,
            role: contact.role,
            buying_role: contact.buying_role ?? null,
            email: contact.email,
            phone: contact.phone,
            profile_url: contact.profile_url,
            source_url: contact.source_url,
          },
          sourceKind,
        );
        return {
          ...contact,
          source_kind: sourceKind,
          buying_role: (contact.buying_role ?? null) as BuyingRole | null,
          field_sources,
          added_by_label:
            sourceKind === 'manual' ? 'Added by ' + contact.created_by : '',
          email: locked ? '' : contact.email,
          phone: locked ? '' : contact.phone,
          evidence: locked ? '' : contact.evidence,
          locked,
          has_email,
          has_phone,
          ...(outreach && has_email ? { outreach: contactOutreach(outreach, contact.email) } : {}),
          relevant:
            sought.categories.includes(contact.role_category) ||
            sought.phrases.some((phrase) => contact.role.toLowerCase().includes(phrase)),
        };
      })
      .sort((a, b) => Number(b.relevant) - Number(a.relevant) || a.id - b.id);
  }

  function install(app: Express) {
    const scope = (req: { params: Record<string, string>; user: User }) => {
      const project = deps.getProject(db, positiveId(req.params.projectId), req.user);
      return { project, lead: readLead(project.id, positiveId(req.params.leadId)) };
    };
    /** Where each detail on the record came from, the people found, and the research log. */
    app.get('/api/projects/:projectId/leads/:leadId/research-profile', (req, res) => {
      const { project, lead } = scope(req);
      const training = trainingFor(project);
      const sees = seesHiddenContacts(req);
      const locked = !stageOpen(currentStage(db, project.id, lead.id)) && !sees;
      const rawCitations = citations(project.id, lead);
      const visibleCitations = locked
        ? // The sentence that names a person often holds their address too.
          rawCitations.filter((item) => !item.field.startsWith('contact_') && !isPrivateContactField(item.field))
        : rawCitations;
      const move = pendingWebsiteMove(db, lead);
      const profile: ResearchProfile = {
        website_move: move && { website: move.website, duplicate: move.duplicate },
        citations: visibleCitations,
        contacts: contactsOf(project, lead.id, sees),
        website_emails: locked ? [] : websiteEmails(db, lead),
        runs: runs(project.id, lead.id),
        roles_sought: rolesSought([training.summary, ...training.criteria]),
        // Who set each company detail, and the imported value research replaced.
        history: leadFieldHistory(db, project.id, lead.id),
      };
      const { citations: cited, runs: passes, history } = profile;
      res.json(locked ? { ...profile, ...withoutContacts(db, lead, { citations: cited, runs: passes, history }) } : profile);
    });
    /**
     * The people on a lead, each with a stable id. This is what campaign enrolment reads to
     * address a particular person rather than the lead's primary contact.
     */
    app.get('/api/projects/:projectId/leads/:leadId/contacts', (req, res) => {
      const { project, lead } = scope(req);
      res.json(contactsOf(project, lead.id, seesHiddenContacts(req)));
    });
    /**
     * Adds a decision-maker contact directly to a lead (manual entry or Chrome Extension capture).
     * Personal names are never written into the audit trail; the row stays erasable via DELETE.
     */
    const addContactSchema = z
      .object({
        name: z.string().trim().min(2).max(120),
        role: z.string().trim().max(120).optional().default(''),
        buying_role: z.enum(BUYING_ROLES).nullable().optional().default(null),
        email: z.string().trim().max(200).optional().default(''),
        phone: z.string().trim().max(60).optional().default(''),
        profile_url: z.string().trim().max(500).optional().default(''),
        source_url: z.string().trim().max(2000).optional().default(''),
        source_kind: z.enum(['manual', 'extension']).optional().default('manual'),
      })
      .strict();
    const editContactSchema = z
      .object({
        name: z.string().trim().min(2).max(120).optional(),
        role: z.string().trim().max(120).optional(),
        buying_role: z.enum(BUYING_ROLES).nullable().optional(),
        email: z.string().trim().max(200).optional(),
        phone: z.string().trim().max(60).optional(),
        profile_url: z.string().trim().max(500).optional(),
        source_url: z.string().trim().max(2000).optional(),
        /** The form showed the saved email and phone, so an emptied box means remove. */
        contacts_visible: z.boolean().optional(),
      })
      .strict();
    const safeContactHttp = (raw: string, fieldName: string) => {
      const val = raw.trim();
      if (!val) return '';
      try {
        return checkedUrl(/^https?:\/\//i.test(val) ? val : 'https://' + val).href;
      } catch {
        throw new HttpError(400, fieldName + ' must be a valid public http(s) URL.');
      }
    };
    app.post('/api/projects/:projectId/leads/:leadId/contacts', (req, res) => {
      const { project, lead } = scope(req);
      const isChrome = req.get('X-Innovista-Capture') === 'chrome';
      const input = addContactSchema.parse(req.body ?? {});
      const cleanEmail = input.email.trim();
      if (cleanEmail) {
        const checked = checkEmail(cleanEmail, lead.website);
        if (!checked.ok) throw new HttpError(400, 'Invalid email address: ' + checked.reason + '.');
      }
      const cleanPhone = input.phone.trim();
      if (cleanPhone) {
        const checked = checkPhone(cleanPhone);
        if (!checked.ok) throw new HttpError(400, 'Invalid phone number: ' + checked.reason + '.');
      }
      const profileUrl = safeContactHttp(input.profile_url, 'Profile URL');
      const sourceUrl = safeContactHttp(input.source_url, 'Source URL');
      const sourceKind = isChrome ? 'extension' : input.source_kind;
      const key = nameKey(input.name);
      if (!key) throw new HttpError(400, 'Enter a valid contact name.');

      let duplicate = false;
      db.transaction(() => {
        const initialSources = buildContactFieldSources(
          {
            name: input.name,
            role: input.role,
            buying_role: input.buying_role,
            email: cleanEmail,
            phone: cleanPhone,
            profile_url: profileUrl,
            source_url: sourceUrl,
          },
          sourceKind,
        );
        const inserted = db
          .prepare(
            `INSERT OR IGNORE INTO lead_contacts
              (project_id,lead_id,name,name_key,role,role_category,buying_role,email,phone,profile_url,source_url,source_kind,field_sources_json,evidence,created_at,created_by)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            project.id,
            lead.id,
            input.name,
            key,
            input.role,
            classifyRole(input.role),
            input.buying_role,
            cleanEmail,
            cleanPhone,
            profileUrl,
            sourceUrl,
            sourceKind,
            JSON.stringify(initialSources),
            sourceKind === 'extension'
              ? 'Captured via Chrome extension by ' + req.user.name + '.'
              : 'Added by ' + req.user.name,
            now(),
            req.user.name,
          );
        if (!inserted.changes) {
          duplicate = true;
          const existing = db
            .prepare(
              'SELECT id,name,role,buying_role,email,phone,profile_url,source_url,source_kind,field_sources_json FROM lead_contacts WHERE project_id=? AND lead_id=? AND name_key=?',
            )
            .get(project.id, lead.id, key) as
            | {
                id: number;
                name: string;
                role: string;
                buying_role: BuyingRole | null;
                email: string;
                phone: string;
                profile_url: string;
                source_url: string;
                source_kind: ContactSourceKind;
                field_sources_json: string;
              }
            | undefined;
          // A duplicate manual/extension submission must NEVER fill blank fields of a
          // website-researched contact while keeping its website source; edit deliberately via PATCH.
          if (existing && existing.source_kind !== 'website') {
            const nextRole = existing.role || input.role;
            const nextBuyingRole = existing.buying_role ?? input.buying_role ?? null;
            const nextEmail = existing.email || cleanEmail;
            const nextPhone = existing.phone || cleanPhone;
            const nextProfile = existing.profile_url || profileUrl;
            const nextSourceUrl = existing.source_url || sourceUrl;

            const sources = parseContactFieldSources(
              existing.field_sources_json,
              existing,
              existing.source_kind,
            );
            if (!existing.role && nextRole) sources.role = sourceKind;
            if (!existing.buying_role && nextBuyingRole) sources.buying_role = sourceKind;
            if (!existing.email && nextEmail) sources.email = sourceKind;
            if (!existing.phone && nextPhone) sources.phone = sourceKind;
            if (!existing.profile_url && nextProfile) sources.profile_url = sourceKind;
            if (!existing.source_url && nextSourceUrl) sources.source_url = sourceKind;

            db.prepare(
              `UPDATE lead_contacts
               SET role=?,role_category=?,buying_role=?,email=?,phone=?,profile_url=?,source_url=?,field_sources_json=?
               WHERE id=? AND project_id=? AND lead_id=?`,
            ).run(
              nextRole,
              classifyRole(nextRole),
              nextBuyingRole,
              nextEmail,
              nextPhone,
              nextProfile,
              nextSourceUrl,
              JSON.stringify(sources),
              existing.id,
              project.id,
              lead.id,
            );
          }
        }
        if (isChrome) {
          recordExtensionCapture(
            db,
            req.user.id,
            project.id,
            duplicate ? 'duplicate' : 'saved',
            null,
            lead.id,
          );
        }
        audit(
          db,
          project.id,
          req.user.name,
          'lead.contact_added',
          lead.name + ' (' + sourceKind + ')',
        );
      })();
      const list = contactsOf(project, lead.id, seesHiddenContacts(req));
      const saved = list.find((c) => nameKey(c.name) === key) ?? null;
      res.status(duplicate ? 200 : 201).json({ contact: saved, duplicate, contacts: list });
    });
    app.patch('/api/projects/:projectId/leads/:leadId/contacts/:contactId', (req, res) => {
      const { project, lead } = scope(req);
      const contactId = positiveId(req.params.contactId);
      const input = editContactSchema.parse(req.body ?? {});

      if (input.email !== undefined && input.email.trim()) {
        const checked = checkEmail(input.email.trim(), lead.website);
        if (!checked.ok) throw new HttpError(400, 'Invalid email address: ' + checked.reason + '.');
      }
      if (input.phone !== undefined && input.phone.trim()) {
        const checked = checkPhone(input.phone.trim());
        if (!checked.ok) throw new HttpError(400, 'Invalid phone number: ' + checked.reason + '.');
      }
      const nextProfileUrl =
        input.profile_url !== undefined ? safeContactHttp(input.profile_url, 'Profile URL') : undefined;
      const nextSourceUrl =
        input.source_url !== undefined ? safeContactHttp(input.source_url, 'Source URL') : undefined;

      const locked = !stageOpen(currentStage(db, project.id, lead.id)) &&
        !(input.contacts_visible && seesHiddenContacts(req));

      db.transaction(() => {
        const existing = db
          .prepare(
            'SELECT id,name,name_key,role,buying_role,email,phone,profile_url,source_url,source_kind,field_sources_json FROM lead_contacts WHERE id=? AND project_id=? AND lead_id=?',
          )
          .get(contactId, project.id, lead.id) as
          | {
              id: number;
              name: string;
              name_key: string;
              role: string;
              buying_role: BuyingRole | null;
              email: string;
              phone: string;
              profile_url: string;
              source_url: string;
              source_kind: ContactSourceKind;
              field_sources_json: string;
            }
          | undefined;
        if (!existing) throw new HttpError(404, 'Contact not found on this lead.');

        const nextName = input.name !== undefined ? input.name : existing.name;
        const nextNameKey = nameKey(nextName);
        if (!nextNameKey) throw new HttpError(400, 'Enter a valid contact name.');
        if (nextNameKey !== existing.name_key) {
          const clash = db
            .prepare(
              'SELECT id FROM lead_contacts WHERE project_id=? AND lead_id=? AND name_key=? AND id<>?',
            )
            .get(project.id, lead.id, nextNameKey, existing.id);
          if (clash) {
            throw new HttpError(409, 'Another contact with that name already exists on this company.');
          }
        }

        const nextRole = input.role !== undefined ? input.role : existing.role;
        const nextBuyingRole =
          input.buying_role !== undefined ? input.buying_role : (existing.buying_role ?? null);
        // Never erase a hidden email/phone when the company stage is locked.
        const nextEmail =
          input.email === undefined
            ? existing.email
            : locked && !input.email.trim() && existing.email
              ? existing.email
              : input.email.trim();
        const nextPhone =
          input.phone === undefined
            ? existing.phone
            : locked && !input.phone.trim() && existing.phone
              ? existing.phone
              : input.phone.trim();
        const finalProfileUrl = nextProfileUrl !== undefined ? nextProfileUrl : existing.profile_url;
        const finalSourceUrl = nextSourceUrl !== undefined ? nextSourceUrl : existing.source_url;

        const sources = parseContactFieldSources(
          existing.field_sources_json,
          existing,
          existing.source_kind ?? 'website',
        );
        const updateProvenance = (
          field: keyof typeof sources,
          prev: string | null,
          next: string | null,
        ) => {
          const p = (prev ?? '').trim();
          const n = (next ?? '').trim();
          if (p === n) return;
          if (n) sources[field] = 'manual';
          else delete sources[field];
        };
        updateProvenance('name', existing.name, nextName);
        updateProvenance('role', existing.role, nextRole);
        updateProvenance('buying_role', existing.buying_role ?? null, nextBuyingRole);
        updateProvenance('email', existing.email, nextEmail);
        updateProvenance('phone', existing.phone, nextPhone);
        updateProvenance('profile_url', existing.profile_url, finalProfileUrl);
        updateProvenance('source_url', existing.source_url, finalSourceUrl);

        db.prepare(
          `UPDATE lead_contacts
           SET name=?, name_key=?, role=?, role_category=?, buying_role=?,
               email=?, phone=?, profile_url=?, source_url=?, field_sources_json=?
           WHERE id=? AND project_id=? AND lead_id=?`,
        ).run(
          nextName,
          nextNameKey,
          nextRole,
          classifyRole(nextRole),
          nextBuyingRole,
          nextEmail,
          nextPhone,
          finalProfileUrl,
          finalSourceUrl,
          JSON.stringify(sources),
          existing.id,
          project.id,
          lead.id,
        );

        // Changing a contact's email stops any queued/blocked sequence for that person so the
        // old address is never mailed and the new address requires explicit re-enrollment.
        if (existing.email.trim().toLowerCase() !== nextEmail.trim().toLowerCase()) {
          db.prepare(
            `UPDATE funnel_enrollments
             SET status='STOPPED', stop_cause='CONTACT_CHANGED', reason=?, updated_at=?
             WHERE project_id=? AND lead_id=? AND contact_id=? AND status IN ('QUEUED','BLOCKED')`,
          ).run(
            'This person’s email address changed after they joined, so the sequence stopped. Add them again to use the new address.',
            now(),
            project.id,
            lead.id,
            existing.id,
          );
        }

        audit(db, project.id, req.user.name, 'lead.contact_updated', lead.name);
      })();

      const list = contactsOf(project, lead.id, seesHiddenContacts(req));
      const updated = list.find((c) => c.id === contactId) ?? null;
      res.json({ contact: updated, contacts: list });
    });
    /** Removes what else IMT holds of people whose rows were just deleted, in the same transaction. */
    function erasePeople(
      projectId: number,
      leadId: number,
      people: { id: number; name: string; email: string; phone: string }[],
      actor: string,
    ) {
      // First, so the address no longer counts as the company's when its mail is erased.
      const company = eraseCompanyEmail(db, { projectId, leadId, people, actor });
      eraseSitePhone(db, projectId, leadId, people.map(({ phone }) => phone), actor);
      for (const { id, email } of people) {
        eraseScheduledContact(db, projectId, leadId, email, id);
        if (company) eraseScheduledContact(db, projectId, leadId, company, id);
      }
      const published = eraseWebsiteEmails(db, projectId, leadId, people);
      stopContactSequences(db, projectId, leadId, people.map(({ id }) => id), [company, ...published]);
      // A finished website search still holds the names it found. One still running skips them.
      db.prepare(
        `DELETE FROM contact_find_tasks WHERE project_id=? AND lead_id=? AND found_json<>'{}'
          AND status NOT IN ('QUEUED','READING')`,
      ).run(projectId, leadId);
      db.prepare('UPDATE leads SET contacts_erased_at=? WHERE id=? AND project_id=?').run(
        now(),
        leadId,
        projectId,
      );
    }
    // Erasure. The row holds the quote that names the person, so deleting it deletes the
    // citation too; nothing about them is left behind in the research log. Whatever campaign
    // mail was still due to reach them stops in the same transaction.
    app.delete('/api/projects/:projectId/leads/:leadId/contacts/:contactId', (req, res) => {
      const { project, lead } = scope(req);
      const contactId = positiveId(req.params.contactId);
      let hadWhatsApp = false;
      db.transaction(() => {
        const existing = db
          .prepare(
            'SELECT id,name,phone,email FROM lead_contacts WHERE id=? AND project_id=? AND lead_id=?',
          )
          .get(contactId, project.id, lead.id) as
          { id: number; name: string; phone: string; email: string } | undefined;
        if (!existing) throw new HttpError(404, 'Contact not found on this lead.');
        hadWhatsApp = hasWhatsAppConsentsForContact(
          db,
          project.id,
          lead.id,
          [existing.phone],
          [existing.id],
        );
        db.prepare('DELETE FROM lead_contacts WHERE id=? AND project_id=? AND lead_id=?').run(
          contactId,
          project.id,
          lead.id,
        );
        erasePeople(project.id, lead.id, [existing], req.user.name);
        audit(db, project.id, req.user.name, 'lead.contact_removed', lead.name);
      })();
      const remaining = contactsOf(project, lead.id, seesHiddenContacts(req));
      if (hadWhatsApp) {
        res.setHeader('X-WhatsApp-Notice', WHATSAPP_REMAINS_NOTICE);
        res.json({ contacts: remaining, whatsapp_notice: WHATSAPP_REMAINS_NOTICE });
        return;
      }
      res.json(remaining);
    });
    app.delete('/api/projects/:projectId/leads/:leadId/contacts', (req, res) => {
      const { project, lead } = scope(req);
      let hadWhatsApp = false;
      db.transaction(() => {
        const rows = db
          .prepare('SELECT id,name,phone,email FROM lead_contacts WHERE project_id=? AND lead_id=?')
          .all(project.id, lead.id) as Array<{ id: number; name: string; phone: string; email: string }>;
        const ids = rows.map((row) => row.id);
        hadWhatsApp = hasWhatsAppConsentsForContact(
          db,
          project.id,
          lead.id,
          rows.map((row) => row.phone),
          ids,
        );
        const result = db
          .prepare('DELETE FROM lead_contacts WHERE project_id=? AND lead_id=?')
          .run(project.id, lead.id);
        erasePeople(project.id, lead.id, rows, req.user.name);
        audit(
          db,
          project.id,
          req.user.name,
          'lead.contact_removed',
          lead.name + ': ' + result.changes + ' researched contact(s) erased.',
        );
      })();
      if (hadWhatsApp) {
        res.setHeader('X-WhatsApp-Notice', WHATSAPP_REMAINS_NOTICE);
        res.json({ contacts: [], whatsapp_notice: WHATSAPP_REMAINS_NOTICE });
        return;
      }
      res.json([]);
    });
  }

  return { run, beforeQualification, qualificationContext, searchedSummary, install };
}
