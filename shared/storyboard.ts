import { z } from 'zod';
import { drawingProblem } from './drawing';

/** The plan of one video: which building blocks are on screen, what they say and when they change. */
const text = (max: number) => z.string().trim().min(1).max(max);
/** 2.5 is halfway through the second sentence of the scene. */
const cue = z.number().min(1).max(12);
const at = cue.optional();
const drawing = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,40}$/)
  .optional();
const place = { column: z.number().int().min(1).max(3).optional(), at };
const status = { status: text(36).optional(), status_kind: z.enum(['good', 'warn']).optional() };
/** One value of a record that changes while it is worked on, such as a missing number that is filled in. */
const change = z.strictObject({ value: text(60), at: cue, flag: z.boolean().optional() });
const press = { button: text(30).optional(), button_done: text(30).optional(), button_at: at };

const block = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('chat'),
    ...place,
    title: text(40),
    subtitle: text(40).optional(),
    phone: z.boolean().optional(),
    messages: z
      .array(
        z.strictObject({
          from: z.enum(['customer', 'business']),
          text: text(180).optional(),
          drawing,
          file: text(30).optional(),
          at,
          marks: z.array(z.strictObject({ text: text(60), at: cue })).min(1).max(5).optional(),
        }),
      )
      .min(1)
      .max(9),
  }),
  z.strictObject({
    type: z.literal('record'),
    ...place,
    ...status,
    ...press,
    title: text(40),
    drawing,
    rows: z
      .array(
        z.strictObject({
          label: text(28),
          value: text(60),
          at,
          flag: z.boolean().optional(),
          changes: z.array(change).min(1).max(2).optional(),
        }),
      )
      .min(1)
      .max(7),
    status_done: text(36).optional(),
    status_at: at,
    // The same button is used again, such as Send question and then Approve.
    next_button: text(30).optional(),
    next_done: text(30).optional(),
    next_at: at,
  }),
  z.strictObject({
    type: z.literal('checklist'),
    ...place,
    title: text(40),
    items: z
      .array(z.strictObject({ text: text(40), at, missing: z.boolean().optional() }))
      .min(2)
      .max(6),
    note: text(60).optional(),
    note_at: at,
  }),
  z.strictObject({
    type: z.literal('table'),
    ...place,
    title: text(40).optional(),
    columns: z.array(text(20)).min(2).max(5),
    rows: z
      .array(z.strictObject({ cells: z.array(text(44)).min(2).max(5), at, flag: z.boolean().optional() }))
      .min(1)
      .max(7),
  }),
  z.strictObject({
    type: z.literal('board'),
    ...place,
    title: text(40).optional(),
    lanes: z.array(text(20)).min(2).max(4),
    cards: z
      .array(
        z.strictObject({
          text: text(36),
          lane: z.number().int().min(1).max(4),
          at,
          moves: z
            .array(z.strictObject({ lane: z.number().int().min(1).max(4), at: cue }))
            .max(3)
            .optional(),
        }),
      )
      .min(1)
      .max(4),
  }),
  z.strictObject({
    type: z.literal('calendar'),
    ...place,
    ...press,
    title: text(40).optional(),
    days: z
      .array(
        z.strictObject({
          name: text(12),
          slots: z.array(z.strictObject({ text: text(26), new: z.boolean().optional(), at })).max(5),
        }),
      )
      .min(2)
      .max(5),
  }),
  z.strictObject({
    type: z.literal('form'),
    ...place,
    ...press,
    title: text(40),
    fields: z.array(z.strictObject({ label: text(24), value: text(50), at })).min(1).max(4),
  }),
  z.strictObject({
    type: z.literal('document'),
    ...place,
    ...status,
    ...press,
    title: text(50),
    to: text(50).optional(),
    text: text(320),
    written_at: at,
  }),
  z.strictObject({
    type: z.literal('website'),
    ...place,
    ...press,
    title: text(40),
    heading: text(60),
    text: text(180).optional(),
    drawing,
    tiles: z.array(z.strictObject({ text: text(30), at })).min(2).max(4).optional(),
  }),
  z.strictObject({
    type: z.literal('quote'),
    ...place,
    title: text(60).optional(),
    text: text(200),
    source: text(70).optional(),
  }),
  z.strictObject({
    type: z.literal('decision'),
    ...place,
    ...status,
    title: text(70),
    text: text(180).optional(),
    options: z.array(text(34)).min(1).max(3),
    chosen: z.number().int().min(1).max(3).optional(),
    chosen_at: at,
    button_done: text(30).optional(),
  }),
  z.strictObject({
    type: z.literal('chart'),
    ...place,
    title: text(40),
    bars: z
      .array(z.strictObject({ label: text(14), value: z.number().min(0).max(1e9), shown: text(10).optional(), at }))
      .min(2)
      .max(6),
  }),
  z.strictObject({ type: z.literal('notice'), ...place, title: text(40).optional(), text: text(60) }),
  z.strictObject({
    type: z.literal('picture'),
    ...place,
    drawing: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
    text: text(50).optional(),
  }),
  z.strictObject({ type: z.literal('shop'), ...place, title: text(34), sign: text(30).optional(), sign_at: at }),
  z.strictObject({ type: z.literal('prepared'), ...place }),
]);

const demo = z.strictObject({
  kind: z.literal('demo'),
  shots: z
    .array(
      z.strictObject({
        layout: z.enum(['1', '1:1', '2:1', '1:2', '3:2', '2:3', '1:1:1']),
        at,
        blocks: z.array(block).min(1).max(5),
      }),
    )
    .min(1)
    .max(3),
});

export const storyboardSchema = z.strictObject({
  drawings: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,40}$/), z.string().min(20).max(9000)).default({}),
  scenes: z
    .array(
      z.discriminatedUnion('kind', [
        demo,
        z.strictObject({
          kind: z.literal('who'),
          steps: z.array(z.strictObject({ title: text(18), text: text(34) })).length(3),
        }),
        z.strictObject({ kind: z.literal('call'), title: text(34).optional(), items: z.array(text(30)).length(3) }),
      ]),
    )
    .min(4)
    .max(6),
});
export type Storyboard = z.infer<typeof storyboardSchema>;

/** Writers often name a lane or an option instead of counting it. */
function countNames(raw: unknown, path = 'plan', depth = 1): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  if (depth > 12) throw new RangeError(path + ': use at most 12 levels.');
  const child = (value: unknown, key: string | number) => countNames(value, path + '.' + key, depth + 1);
  if (Array.isArray(raw)) return raw.map(child);
  const o = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, child(v, k)]));
  if (o.type === 'decision' && typeof o.chosen === 'string' && Array.isArray(o.options))
    return { ...o, chosen: o.options.indexOf(o.chosen) + 1 || Number(o.chosen) };
  if (o.type !== 'board' || !Array.isArray(o.lanes) || !Array.isArray(o.cards)) return o;
  const lanes = o.lanes;
  const count = (x: unknown): unknown => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return x;
    const item = x as Record<string, unknown>;
    return {
      ...item,
      lane: typeof item.lane === 'string' ? lanes.indexOf(item.lane) + 1 : item.lane,
      ...(Array.isArray(item.moves) ? { moves: item.moves.map(count) } : {}),
    };
  };
  return { ...o, cards: o.cards.map(count) };
}

/** Everything wrong with a plan, in words the writer can act on. */
export function storyboardProblems(
  raw: unknown,
  lines: number[],
  photos: string[] = [],
): { board: Storyboard | null; problems: string[] } {
  let normalized: unknown;
  try {
    normalized = countNames(raw);
  } catch (error) {
    return { board: null, problems: [error instanceof RangeError ? error.message : 'Invalid plan.'] };
  }
  const parsed = storyboardSchema.safeParse(normalized);
  if (!parsed.success)
    return {
      board: null,
      problems: parsed.error.issues.slice(0, 12).map((i) => `${i.path.join('.') || 'plan'}: ${i.message}`),
    };
  const board = parsed.data;
  const problems: string[] = [];
  if (board.scenes.length !== lines.length) problems.push(`The script has ${lines.length} scenes, the plan ${board.scenes.length}.`);
  if (board.scenes[0]!.kind !== 'demo') problems.push('Scene 1 must be a demo scene.');
  if (board.scenes.filter((s) => s.kind === 'who').length !== 1) problems.push('One scene must be "who".');
  if (board.scenes.at(-1)!.kind !== 'call' || board.scenes.filter((s) => s.kind === 'call').length !== 1)
    problems.push('Only the last scene must be "call".');
  for (const [name, svg] of Object.entries(board.drawings)) {
    const wrong = drawingProblem(svg);
    if (wrong) problems.push(`Drawing "${name}" ${wrong}.`);
  }
  let prepared = 0;
  board.scenes.forEach((scene, n) => {
    if (scene.kind !== 'demo') return;
    let before = 0;
    scene.shots.forEach((shot, k) => {
      const where = `Scene ${n + 1}, shot ${k + 1}`;
      if (k && (shot.at ?? 0) <= before) problems.push(`${where} needs "at" later than the shot before it.`);
      before = shot.at ?? 1;
      const columns = shot.layout.split(':').length;
      const used = new Set(shot.blocks.map((b) => b.column ?? 1));
      for (let c = 1; c <= columns; c++) if (!used.has(c)) problems.push(`${where} leaves column ${c} empty.`);
      if (Math.max(...used) > columns) problems.push(`${where} uses a column its layout does not have.`);
      for (const b of shot.blocks) {
        if (b.type === 'prepared') prepared += n === 0 ? 1 : 2;
        const names = [
          'drawing' in b ? b.drawing : undefined,
          ...(b.type === 'chat' ? b.messages.map((m) => m.drawing) : []),
        ];
        for (const d of names) if (d && !photos.includes(d) && (!Object.hasOwn(board.drawings, d) || typeof board.drawings[d] !== 'string')) problems.push(`${where} uses the drawing "${d}", which is missing.`);
        if (b.type === 'chat' && b.messages.some((m) => !m.text && !m.drawing && !m.file)) problems.push(`${where} has an empty message.`);
        if (b.type === 'table' && b.rows.some((r) => r.cells.length !== b.columns.length)) problems.push(`${where} has a table row with the wrong number of cells.`);
        if (b.type === 'board' && b.cards.some((c) => [c.lane, ...(c.moves ?? []).map((m) => m.lane)].some((l) => l > b.lanes.length))) problems.push(`${where} moves a card to a lane that does not exist.`);
        if (b.type === 'chat')
          for (const m of b.messages)
            for (const mark of m.marks ?? [])
              if (!m.text?.includes(mark.text)) problems.push(`${where} marks "${mark.text}", which is not in that message.`);
        if (b.type === 'record') {
          if ((b.next_button || b.next_at) && !(b.next_button && b.next_at && b.button && b.button_at && b.next_at > b.button_at))
            problems.push(`${where} needs "next_button" and a "next_at" later than "button_at" in "${b.title}".`);
          const until = scene.shots[k + 1]?.at ?? Infinity;
          if (b.status_done && !(b.status && b.status_at)) problems.push(`${where} has "status_done" in "${b.title}" without "status" and "status_at".`);
          const late = [...b.rows.flatMap((r) => (r.changes ?? []).map((c) => c.at)), b.status_at ?? 0, b.next_at ?? 0].some((c) => c >= until);
          if (late) problems.push(`${where} changes "${b.title}" after the next shot has begun. Change it earlier, or show the record in the next shot.`);
          const start = Math.max(b.at ?? 0, shot.at ?? 0);
          if (b.rows.some((r) => (r.changes ?? []).some((c, i, all) => c.at <= (i ? all[i - 1]!.at : Math.max(r.at ?? 0, start)))))
            problems.push(`${where} changes a row of "${b.title}" before it is shown. Each change needs a later "at" than the one before it.`);
        }
        if (b.type === 'decision' && (b.chosen ?? 0) > b.options.length) problems.push(`${where} chooses an option that does not exist.`);
      }
    });
    const cues = [...JSON.stringify(scene).matchAll(/"(?:\w+_)?at":([\d.]+)/g)].map((m) => Number(m[1]));
    if (cues.some((c) => c >= (lines[n] ?? 0) + 1)) problems.push(`Scene ${n + 1} has only ${lines[n]} sentences, so every "at" must be under ${(lines[n] ?? 0) + 1}.`);
  });
  if (prepared !== 1) problems.push('Scene 1 must hold the "prepared" block once, and no other scene may.');
  return { board, problems };
}

/** A video of only words and boxes looks like a template, so every plan needs pictures of the company's work. */
export function pictureProblems(board: Storyboard) {
  const problems: string[] = [];
  const pictured = board.scenes.map((scene) => new Set(
    scene.kind !== 'demo' ? [] : scene.shots.flatMap((s, i) => {
      // What comes after the next shot has begun is never seen.
      const seen = (at?: number) => (at ?? 0) < (scene.shots[i + 1]?.at ?? Infinity);
      return s.blocks.filter((b) => seen(b.at)).flatMap((b) => [
        ...('drawing' in b && b.drawing ? [b.drawing] : []),
        ...(b.type === 'chat' ? b.messages.flatMap((m) => (m.drawing && seen(m.at) ? [m.drawing] : [])) : []),
      ]);
    }),
  ));
  const shown = new Set(pictured.flatMap((names) => [...names]));
  if (shown.size < 2) problems.push('Show at least 2 different pictures: their photos, or drawings of things from their business.');
  if (!pictured[0]?.size) problems.push('Scene 1 needs a picture: one of their photos, or a drawing.');
  if (pictured.filter((names) => names.size).length < 2) problems.push('Pictures must be in at least 2 demo scenes.');
  return problems;
}
