import { assistantOptions, type OptionGroup } from '../../shared/assistant-options';
import type { View } from '../../shared/project-nav';
import type { Project, User } from '../../shared/types';
import type { DB } from '../database';
import { latestReply } from './changes';
import { whyNowStages } from './company-sources';
import { sendEnabled, toolsEnabled } from './guard';
import { pickSkill } from './skills';
import { toolSpecs } from './tools';
// After the tools: stages and the intake schema import each other, and this order loads both.
import { stageOpen } from '../contact-privacy';
import { currentStage } from '../stages';

// Fixed whole-message forms only, so a real question ("what can I do to win this deal") still
// goes to the engine.
const ask =
  /^(?:(?:hi|hello|hey|ok|okay|so)[,!.\s]+)*(?:(?:what|which)\s+(?:all\s+|else\s+|things\s+)*(?:(?:can|could|cann)\s+(?:i|we|you)|(?:i|we|you)\s+(?:can|could|cann))\s+(?:do|ask(?:\s+you)?|use|help(?:\s+(?:me|us))?(?:\s+with)?)|what\s+(?:do|are)\s+you\s+(?:do|able\s+to\s+do|for)|how\s+(?:can|could)\s+you\s+help(?:\s+(?:me|us))?|what\s+are\s+your\s+(?:capabilities|features|skills)|help|capabilities)(?:\s+(?:here|for\s+me|with\s+you|in\s+imt|(?:on|in)\s+this\s+(?:page|screen|view)))*\s*[?.!]*$/i;

export function capabilityQuestion(text: string) {
  const request = text
    .trim()
    .replace(/^(?:please|can you tell me|tell me|show me)\s+/i, '')
    .replace(/\s+/g, ' ');
  return ask.test(request);
}

// Features that run without chat tools: briefs, email help, practice, coaching and answers. Email
// help ends in a card, so it needs the switches on or its Confirm would be refused.
function features(
  { db, project, user: { role } }: { db: DB; project: Project; user: User },
  companyId: number | null,
  on: boolean,
): string[] {
  const names = ['answers'];
  if (role === 'admin') names.push('coach');
  if (companyId === null) return names;
  names.push('brief');
  if (role !== 'admin') names.push('practice');
  if (role !== 'sales' && whyNowStages.includes(currentStage(db, project.id, companyId)))
    names.push('why');
  // Contact waits until the company is checked and qualified.
  if (on && stageOpen(currentStage(db, project.id, companyId))) {
    if (role !== 'sales') names.push('email');
    if (latestReply(db, project.id, companyId)) names.push('reply');
  }
  return names;
}

/**
 * What this person can ask on this page, from the same tool list the chat would get (role, page
 * and switches). Built from code only: no AI call and the same answer every time.
 */
export function capabilityAnswer(
  ctx: { db: DB; project: Project; user: User },
  view: View,
  companyId: number | null,
): string {
  const { db, project, user } = ctx;
  const skill = pickSkill(view, companyId, user.role);
  const on = toolsEnabled(db, project.id, user.id).ok;
  const names = on
    ? toolSpecs(skill, user.role, sendEnabled(db, project.id)).map((t) => t.name)
    : [];
  const available = new Set([...names, ...features(ctx, companyId, on)]);
  if (companyId !== null) {
    const stage = currentStage(db, project.id, companyId);
    if (stage !== 'NOT_A_FIT') available.delete('propose_reopen');
    if (!stageOpen(stage))
      for (const name of ['propose_call', 'propose_email_send']) available.delete(name);
  }
  const groups: OptionGroup[] = ['Find out', 'Get things done', 'Build'];
  const lines = [
    on
      ? 'Choose what you want to do. A change is prepared as a card and happens only when you press Confirm.'
      : 'Assistant tools are off for you here, so I cannot read or prepare anything. These still work:',
  ];
  for (const group of groups) {
    const items = assistantOptions
      .filter((o) => o.group === group && o.needs.every((need) => available.has(need)))
      .map((o) => o.text);
    if (items.length) lines.push('', `**${group}**`, ...items.map((item) => '- ' + item));
  }
  const starters = (skill.starters ?? []).filter((s) => available.has(s.tool)).slice(0, 4);
  if (starters.length) lines.push('', '**Try asking**', ...starters.map((s) => '- ' + s.text));
  return lines.join('\n');
}
