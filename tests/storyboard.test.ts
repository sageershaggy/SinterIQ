import assert from 'node:assert/strict';
import test from 'node:test';
import { drawingProblem } from '../shared/drawing';
import { pictureProblems, storyboardProblems } from '../shared/storyboard';

const lines = [2, 2, 4, 3, 4];
const svg = (body: string) => '<svg viewBox="0 0 600 340">' + body + '</svg>';
const pump = svg(
  '<g><rect width="600" height="340" fill="#eee"/><circle cx="80" cy="80" r="35"/></g>',
);
const notice = { type: 'notice', text: 'Check the size' };
const prepared = { type: 'prepared' };
const shot = (...blocks: unknown[]) => ({ layout: '1', blocks });
const demo = (...blocks: unknown[]) => ({ kind: 'demo', shots: [shot(...blocks)] });
const who = {
  kind: 'who',
  steps: ['Read', 'Check', 'Ask'].map((title) => ({ title, text: 'Pump dimensions' })),
};
const call = { kind: 'call', items: ['Sketch', 'Checklist', 'Quote'] };
const decision = { type: 'decision', title: 'Which size?', options: ['Small', 'Large'] };
const board = { type: 'board', lanes: ['New', 'Checked'] };
const scenes = [demo(prepared), who, demo(notice), demo(decision), call];
const plan = (scene: unknown = scenes[2]) => ({
  drawings: { pump },
  scenes: [scenes[0], who, scene, scenes[3], call],
});
const withBlock = (block: unknown) => plan(demo(block));

function valid(input: unknown, counts = lines) {
  const { board, problems } = storyboardProblems(input, counts);
  assert.deepEqual(problems, []);
  assert.ok(board);
  return board;
}

function rejects(input: unknown, reason: RegExp) {
  const { problems } = storyboardProblems(input, lines);
  assert.match(problems.join('\n'), reason);
}

function malformed(input: unknown, path?: string) {
  const { board, problems } = storyboardProblems(input, lines);
  assert.equal(board, null);
  assert.ok(problems.length > 0 && problems.length <= 12);
  assert.ok(problems.every((problem) => problem.trim().length > 0));
  if (path)
    assert.ok(
      problems.some((p) => p.startsWith(path + ':')),
      problems.join('\n'),
    );
}

test('a five-scene plan accepts fractional cues, named lanes, moves and choices', () => {
  const input = plan({
    kind: 'demo',
    shots: [
      {
        layout: '2:1',
        blocks: [
          {
            ...board,
            cards: [{ text: 'Quote', lane: 'New', moves: [{ lane: 'Checked', at: 1.5 }] }],
          },
          { type: 'picture', column: 2, drawing: 'pump' },
        ],
      },
      { ...shot({ ...decision, chosen: 'Large', chosen_at: 4.99 }), at: 2.5 },
    ],
  });
  const before = structuredClone(input);
  const scene = valid(input).scenes[2];
  assert.deepEqual(input, before);
  assert.equal(scene.kind, 'demo');
  const [cards] = scene.shots[0].blocks;
  assert.equal(cards.type, 'board');
  assert.deepEqual(cards.cards, [{ text: 'Quote', lane: 1, moves: [{ lane: 2, at: 1.5 }] }]);
  const [choice] = scene.shots[1].blocks;
  assert.equal(choice.type, 'decision');
  assert.equal(choice.chosen, 2);
});

test('drawings default to empty and numeric option strings count from one', () => {
  assert.deepEqual(valid({ scenes }).drawings, {});
  const scene = valid(withBlock({ ...decision, chosen: '2' })).scenes[2];
  assert.equal(scene.kind, 'demo');
  const [choice] = scene.shots[0].blocks;
  assert.equal(choice.type, 'decision');
  assert.equal(choice.chosen, 2);
});

test('photos are used by name, and a video without enough pictures is sent back', () => {
  const picture = (drawing: string) => ({ type: 'picture', drawing });
  const withPictures = (...names: string[][]) => ({
    drawings: { pump },
    scenes: [
      demo(prepared, ...(names[0] ?? []).map(picture)), who,
      demo(notice, ...(names[1] ?? []).map(picture)), demo(decision), call,
    ],
  });
  const photos = ['photo1', 'photo2', 'photo3', 'photo4'];
  const check = (names: string[][], own = photos) => {
    const { board, problems } = storyboardProblems(withPictures(...names), lines, own);
    assert.deepEqual(problems, []);
    return pictureProblems(board!).join('\n');
  };
  assert.equal(check([['photo1'], ['photo2', 'photo4']]), '');
  // Photos are never compulsory: one that does not fit the story is worse than a drawing.
  assert.equal(check([['photo1'], ['pump']]), '');
  assert.match(check([[], ['photo1', 'photo2']]), /Scene 1 needs a picture/);
  assert.match(check([['pump'], []], []), /at least 2 different pictures[^]*2 demo scenes/);
  assert.equal(check([['photo1'], ['pump']], ['photo1']), '');
  const late = withPictures(['photo1'], []) as { drawings: object; scenes: unknown[] };
  late.scenes[2] = { kind: 'demo', shots: [
    shot({ ...picture('photo2'), at: 3 }, notice), { ...shot(notice), at: 2 },
  ] };
  assert.match(pictureProblems(storyboardProblems(late, lines, photos).board!).join(), /at least 2 different pictures/);
  // A photo the company does not have is a missing drawing.
  assert.match(storyboardProblems(withPictures(['photo9']), lines, photos).problems.join(), /"photo9", which is missing/);
});

test('a record can fill in a missing value later and end approved', () => {
  const rows = [{ label: 'Day', value: 'Missing', flag: true, changes: [{ value: 'Thursday', at: 2, flag: false }] }];
  const record = { type: 'record', title: 'Booking', status: 'Draft', status_done: 'Approved', status_at: 3, rows };
  valid(plan(demo(record)));
  // A change needs its moment, and it must fall inside the scene.
  rejects(plan(demo({ ...record, rows: [{ ...rows[0], changes: [{ value: 'Thursday' }] }] })), /changes/);
  valid(plan(demo({ ...record, button: 'Send question', button_at: 2, next_button: 'Approve', next_at: 3 })));
  rejects(plan(demo({ ...record, button: 'Send question', button_at: 3, next_button: 'Approve', next_at: 2 })), /later than "button_at"/);
  rejects(plan(demo({ ...record, next_button: 'Approve', next_at: 3 })), /later than "button_at"/);
  const chat = { type: 'chat', title: 'Customer', messages: [{ from: 'customer', text: 'A check-up on Tuesday', marks: [{ text: 'Tuesday', at: 2 }] }] };
  valid(plan(demo(chat)));
  rejects(plan(demo({ ...chat, messages: [{ ...chat.messages[0], marks: [{ text: 'Friday', at: 2 }] }] })), /not in that message/);
  rejects(plan(demo({ ...record, status_at: 11 })), /every "at" must be under/);
  rejects(plan(demo({ ...record, status_at: undefined })), /"status_done" in "Booking" without/);
  rejects(plan(demo({ ...record, rows: [{ ...rows[0], at: 2.5 }] })), /before it is shown/);
  rejects(plan({ kind: 'demo', shots: [shot(record), { ...shot(notice), at: 2.5 }] }), /after the next shot has begun/);
});

test('the plan and script must agree on scene count', () => {
  const four = { scenes: [demo(prepared), who, demo(notice), call] };
  valid(four, [2, 2, 4, 4]);
  rejects(four, /script has 5 scenes, the plan 4/);
  valid(
    { scenes: [demo(prepared), who, demo(notice), demo(notice), demo(decision), call] },
    [2, 2, 4, 4, 3, 4],
  );
});

const sceneCases: [string, unknown[], RegExp][] = [
  [
    'start with a demo',
    [who, demo(prepared), demo(notice), demo(decision), call],
    /Scene 1 must be a demo/,
  ],
  [
    'include who',
    [demo(prepared), demo(notice), demo(notice), demo(decision), call],
    /One scene must be "who"/,
  ],
  ['only one who', [demo(prepared), who, who, demo(decision), call], /One scene must be "who"/],
  ['include a call', [...scenes.slice(0, 4), demo(notice)], /Only the last scene must be "call"/],
  [
    'end with the call',
    [demo(prepared), who, call, demo(notice), demo(decision)],
    /Only the last scene must be "call"/,
  ],
  [
    'only one call',
    [demo(prepared), who, call, demo(decision), call],
    /Only the last scene must be "call"/,
  ],
  ['include prepared', [demo(notice), ...scenes.slice(1)], /"prepared" block once/],
  ['only one prepared', [demo(prepared, prepared), ...scenes.slice(1)], /"prepared" block once/],
  [
    'prepared belongs in scene one',
    [demo(notice), who, demo(prepared), demo(decision), call],
    /"prepared" block once/,
  ],
  ['no later prepared block', plan(demo(prepared)).scenes, /"prepared" block once/],
];
for (const [rule, scenes, reason] of sceneCases) test(rule, () => rejects({ scenes }, reason));

test('every subsequent shot needs a strictly later cue', () => {
  const first = shot(notice);
  for (const at of [undefined, 1])
    rejects(plan({ kind: 'demo', shots: [first, { ...first, at }] }), /shot 2 needs "at" later/);
  for (const at of [2, 2.5])
    rejects(
      plan({ kind: 'demo', shots: [first, { ...first, at: 2.5 }, { ...first, at }] }),
      /shot 3 needs "at" later/,
    );
});

test('all layout columns must be occupied and blocks must stay within the grid', () => {
  for (const layout of ['1', '1:1', '2:1', '1:2', '3:2', '2:3', '1:1:1']) {
    const blocks = layout.split(':').map((_, i) => ({ ...notice, column: i + 1 }));
    valid(plan({ kind: 'demo', shots: [{ layout, blocks }] }));
  }
  rejects(
    plan({
      kind: 'demo',
      shots: [{ layout: '1:1:1', blocks: [notice, { ...notice, column: 3 }] }],
    }),
    /shot 1 leaves column 2 empty/,
  );
  rejects(withBlock({ ...notice, column: 2 }), /uses a column its layout does not have/);
});

const lastCue = /Scene 3 has only 4 sentences, so every "at" must be under 5/;
test('the sentence limit covers shots, blocks, nested changes and named cues', () => {
  rejects(plan({ kind: 'demo', shots: [shot(notice), { ...shot(notice), at: 5 }] }), lastCue);
  for (const block of [
    { ...notice, at: 5 },
    { ...board, cards: [{ text: 'Quote', lane: 1, moves: [{ lane: 2, at: 5 }] }] },
    { type: 'chat', title: 'Sizes', messages: [{ from: 'customer', text: 'Small', at: 5 }] },
    { ...decision, chosen: 1, chosen_at: 5 },
    { type: 'shop', title: 'Pumps', sign_at: 5 },
    { type: 'checklist', title: 'Order', items: [{ text: 'Size' }, { text: 'Date' }], note_at: 5 },
    { type: 'document', title: 'Quote', text: 'Ready', written_at: 5 },
    { type: 'document', title: 'Quote', text: 'Ready', button_at: 5 },
  ])
    rejects(withBlock(block), lastCue);
});

const chat = (message: unknown) => ({ type: 'chat', title: 'Sizes', messages: [message] });
const table = { type: 'table', columns: ['Size', 'Price'] };
const card = { text: 'Quote', lane: 1 };
const blockCases: [string, unknown, RegExp][] = [
  ['missing picture', { type: 'picture', drawing: 'lost' }, /drawing "lost", which is missing/],
  [
    'missing chat drawing',
    chat({ from: 'business', drawing: 'lost' }),
    /drawing "lost", which is missing/,
  ],
  ['empty message', chat({ from: 'customer' }), /empty message/],
  ['too many cells', { ...table, rows: [{ cells: ['S', '4', 'Extra'] }] }, /wrong number of cells/],
  [
    'too few cells',
    { ...table, columns: ['Size', 'Price', 'Stock'], rows: [{ cells: ['S', '4'] }] },
    /wrong number of cells/,
  ],
  [
    'unknown starting lane',
    { ...board, cards: [{ ...card, lane: 3 }] },
    /lane that does not exist/,
  ],
  [
    'unknown move destination',
    { ...board, cards: [{ ...card, moves: [{ lane: 3, at: 2 }] }] },
    /lane that does not exist/,
  ],
  ['unknown choice', { ...decision, chosen: 3 }, /option that does not exist/],
];
for (const [rule, block, reason] of blockCases) test(rule, () => rejects(withBlock(block), reason));

test('a message may contain only a drawing, only a file or only text', () => {
  for (const content of [{ drawing: 'pump' }, { file: 'size.pdf' }, { text: 'Small' }])
    valid(withBlock(chat({ from: 'customer', ...content })));
});

test('malformed values return bounded, nonempty problems without throwing', () => {
  for (const input of [
    null,
    undefined,
    false,
    42,
    '',
    '[]',
    [],
    {},
    { scenes: null },
    { scenes: Array(20).fill(null) },
    plan(null),
    plan({ kind: 'other' }),
    demo(null),
    plan({ kind: 'demo', shots: [null] }),
    withBlock(null),
    withBlock({ type: 'unknown' }),
    withBlock(chat(null)),
    withBlock({ ...board, cards: [42] }),
    withBlock({ ...decision, options: null }),
  ])
    malformed(input);
  const manyErrors = { scenes: Array(5).fill(demo(null, null, null, null, null)) };
  assert.equal(storyboardProblems(manyErrors, lines).problems.length, 12);
});

test('unexpected keys are rejected at every level', () => {
  const extra = { unexpected: true };
  for (const input of [
    { ...plan(), ...extra },
    plan({ ...demo(notice), ...extra }),
    plan({ kind: 'demo', shots: [{ ...shot(notice), ...extra }] }),
    withBlock({ ...notice, ...extra }),
    withBlock(chat({ from: 'customer', text: 'Hi', ...extra })),
  ])
    malformed(input);
});

test('scene, step, item, shot and block counts are bounded', () => {
  for (const n of [3, 7]) malformed({ scenes: Array(n).fill(demo(notice)) }, 'scenes');
  for (const n of [2, 4]) {
    malformed(plan({ ...who, steps: Array(n).fill(who.steps[0]) }), 'scenes.2.steps');
    malformed(plan({ ...call, items: Array(n).fill('Item') }), 'scenes.2.items');
  }
  for (const n of [0, 4])
    malformed(plan({ kind: 'demo', shots: Array(n).fill(shot(notice)) }), 'scenes.2.shots');
  for (const n of [0, 6])
    malformed(plan(demo(...Array(n).fill(notice))), 'scenes.2.shots.0.blocks');
  malformed(
    plan({ kind: 'demo', shots: [{ layout: '4:1', blocks: [notice] }] }),
    'scenes.2.shots.0.layout',
  );
});

const blockPath = 'scenes.2.shots.0.blocks.0.';
test('invalid numbers, unknown names, enums and blank strings identify the field', () => {
  for (const column of [0, 1.5, 4, '1'])
    malformed(withBlock({ ...notice, column }), blockPath + 'column');
  for (const at of [0.99, 12.01, NaN, Infinity, '2'])
    malformed(withBlock({ ...notice, at }), blockPath + 'at');
  for (const chosen of [0, 1.5, 4, 'Missing'])
    malformed(withBlock({ ...decision, chosen }), blockPath + 'chosen');
  for (const lane of [0, 1.5, 5, 'Missing']) {
    malformed(withBlock({ ...board, cards: [{ ...card, lane }] }), blockPath + 'cards.0.lane');
    malformed(
      withBlock({ ...board, cards: [{ ...card, moves: [{ lane, at: 1 }] }] }),
      blockPath + 'cards.0.moves.0.lane',
    );
  }
  malformed(
    withBlock({ ...board, cards: [{ ...card, moves: [{ lane: 2 }] }] }),
    blockPath + 'cards.0.moves.0.at',
  );
  malformed(withBlock(chat({ from: 'other', text: 'Hello' })), blockPath + 'messages.0.from');
  malformed(withBlock({ ...decision, status_kind: 'other' }), blockPath + 'status_kind');
  malformed(withBlock({ ...notice, text: '  ' }), blockPath + 'text');
  for (const value of [-1, 1e9 + 1]) {
    const bar = { label: 'Parts', value };
    malformed(
      withBlock({ type: 'chart', title: 'Stock', bars: [bar, bar] }),
      blockPath + 'bars.0.value',
    );
  }
});

// Start each boundary check with a valid block so an unrelated schema error cannot satisfy it.
const recordRow = { label: 'Size', value: 'Small' };
const slot = { text: 'Review' };
const day = { name: 'Monday', slots: [slot] };
const bar = { label: 'Small', value: 10 };
const record = { type: 'record', title: 'Pump', rows: [recordRow] };
const checklist = { type: 'checklist', title: 'Order', items: [slot, slot] };
const row = { cells: ['Small', '10'] };
const website = { type: 'website', title: 'Store', heading: 'Pumps' };
const form = { type: 'form', title: 'Order', fields: [recordRow] };
const chart = { type: 'chart', title: 'Stock', bars: [bar, bar] };
const move = { lane: 2, at: 2 };
const message = { from: 'customer', text: 'Size?' };
const lists: [string, number, number, unknown, (values: unknown[]) => unknown][] = [
  ['messages', 1, 9, message, (messages) => ({ ...chat(message), messages })],
  ['record rows', 1, 7, recordRow, (rows) => ({ ...record, rows })],
  ['checklist items', 2, 6, slot, (items) => ({ ...checklist, items })],
  [
    'table columns and cells',
    2,
    5,
    'Size',
    (columns) => ({ ...table, columns, rows: [{ cells: columns }] }),
  ],
  ['table rows', 1, 7, row, (rows) => ({ ...table, rows })],
  ['lanes', 2, 4, 'Lane', (lanes) => ({ ...board, lanes, cards: [card] })],
  ['cards', 1, 4, card, (cards) => ({ ...board, cards })],
  ['moves', 0, 3, move, (moves) => ({ ...board, cards: [{ ...card, moves }] })],
  ['days', 2, 5, day, (days) => ({ type: 'calendar', days })],
  ['slots', 0, 5, slot, (slots) => ({ type: 'calendar', days: [day, { ...day, slots }] })],
  ['fields', 1, 4, recordRow, (fields) => ({ ...form, fields })],
  ['tiles', 2, 4, slot, (tiles) => ({ ...website, tiles })],
  ['options', 1, 3, 'Ask', (options) => ({ ...decision, options })],
  ['bars', 2, 6, bar, (bars) => ({ ...chart, bars })],
];
for (const [name, min, max, item, make] of lists) {
  test(name + ' respect the list bounds', () => {
    const input = (n: number) => withBlock(make(Array(n).fill(item)));
    valid(input(min));
    valid(input(max));
    if (min) malformed(input(min - 1));
    malformed(input(max + 1));
  });
}

const textLimits: [string, number, (text: string) => unknown][] = [
  ['chat title and subtitle', 40, (title) => ({ ...chat(message), title, subtitle: title })],
  ['message', 180, (text) => chat({ ...message, text })],
  ['file', 30, (file) => chat({ ...message, file })],
  ['status', 36, (status) => ({ ...record, status })],
  ['button', 30, (button) => ({ ...record, button, button_done: button })],
  ['row label', 28, (label) => ({ ...record, rows: [{ ...recordRow, label }] })],
  ['row value', 60, (value) => ({ ...record, rows: [{ ...recordRow, value }] })],
  ['checklist item', 40, (text) => ({ ...checklist, items: [slot, { text }] })],
  ['note', 60, (note) => ({ ...checklist, note })],
  ['column', 20, (text) => ({ ...table, columns: ['Size', text], rows: [row] })],
  ['cell', 44, (text) => ({ ...table, rows: [{ cells: ['Small', text] }] })],
  ['lane', 20, (text) => ({ ...board, lanes: [text, 'New'], cards: [card] })],
  ['card', 36, (text) => ({ ...board, cards: [{ ...card, text }] })],
  ['day', 12, (name) => ({ type: 'calendar', days: [day, { ...day, name }] })],
  ['slot', 26, (text) => ({ type: 'calendar', days: [day, { ...day, slots: [{ text }] }] })],
  ['field label', 24, (label) => ({ ...form, fields: [{ ...recordRow, label }] })],
  ['field value', 50, (value) => ({ ...form, fields: [{ ...recordRow, value }] })],
  [
    'document title and recipient',
    50,
    (title) => ({ type: 'document', title, to: title, text: 'Quote' }),
  ],
  ['document', 320, (text) => ({ type: 'document', title: 'Quote', text })],
  ['heading', 60, (heading) => ({ ...website, heading })],
  ['website', 180, (text) => ({ ...website, text })],
  ['tile', 30, (text) => ({ ...website, tiles: [slot, { text }] })],
  ['quote title', 60, (title) => ({ type: 'quote', title, text: 'Pumps' })],
  ['quote', 200, (text) => ({ type: 'quote', text })],
  ['source', 70, (source) => ({ type: 'quote', text: 'Pumps', source })],
  ['decision title', 70, (title) => ({ ...decision, title })],
  ['decision', 180, (text) => ({ ...decision, text })],
  ['option', 34, (text) => ({ ...decision, options: [text] })],
  ['bar label', 14, (label) => ({ ...chart, bars: [bar, { ...bar, label }] })],
  ['bar value label', 10, (shown) => ({ ...chart, bars: [bar, { ...bar, shown }] })],
  ['notice', 60, (text) => ({ ...notice, text })],
  ['picture', 50, (text) => ({ type: 'picture', drawing: 'pump', text })],
  ['shop title', 34, (title) => ({ type: 'shop', title })],
  ['shop sign', 30, (sign) => ({ type: 'shop', title: 'Store', sign })],
];
test('block text accepts the limit and rejects one extra character', () => {
  for (const [name, max, make] of textLimits) {
    const text = 'x'.repeat(max);
    assert.deepEqual(storyboardProblems(withBlock(make(text)), lines).problems, [], name);
    assert.equal(storyboardProblems(withBlock(make(text + 'x')), lines).board, null, name);
  }
});

test('who and call have short titles, steps and items', () => {
  const step = (title: string, text: string) => ({
    ...who,
    steps: [{ title, text }, ...who.steps.slice(1)],
  });
  malformed(plan(step('x'.repeat(19), 'Read')), 'scenes.2.steps.0.title');
  malformed(plan(step('Read', 'x'.repeat(35))), 'scenes.2.steps.0.text');
  malformed(plan({ ...call, title: 'x'.repeat(35) }), 'scenes.2.title');
  malformed(plan({ ...call, items: ['x'.repeat(31), 'A', 'B'] }), 'scenes.2.items.0');
});

test('the drawing dictionary and its references require short identifiers', () => {
  for (const key of ['', 'two words', '../pump', 'a'.repeat(41)]) {
    malformed({ ...plan(), drawings: { [key]: pump } });
    malformed(withBlock({ type: 'picture', drawing: key }), blockPath + 'drawing');
    malformed(withBlock(chat({ ...message, drawing: key })), blockPath + 'messages.0.drawing');
  }
  malformed({ ...plan(), drawings: { pump: 'short' } }, 'drawings.pump');
  const key = 'A_1-'.repeat(10);
  valid({ ...withBlock({ type: 'picture', drawing: key }), drawings: { [key]: pump } });
});

test('plain shapes and local paint references are accepted', () => {
  const gradient = svg(
    '<defs><linearGradient id="ink"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect width="600" height="340" fill="url(#ink)"/>',
  );
  for (const drawing of [pump, gradient]) {
    assert.equal(drawingProblem(drawing), null);
    valid({ ...withBlock({ type: 'picture', drawing: 'pump' }), drawings: { pump: drawing } });
  }
});

const hostile: [string, string, RegExp][] = [
  ['missing viewBox', '<svg><rect width="50"/></svg>', /viewBox/],
  ['script', svg('<script>alert(1)</script>'), /script/],
  ['event handler', svg('<rect onclick="alert(1)"/>'), /onclick/],
  ['external reference', svg('<image href="https://assets.example/pump.png"/>'), /image/],
  ['external paint', svg('<rect fill="url(https://assets.example/ink)"/>'), /link in fill/],
  ['relative paint', svg('<rect fill="url(other.svg#ink)"/>'), /link in fill/],
  ['foreignObject', svg('<foreignObject><div/></foreignObject>'), /foreignObject/],
  ['style with url', svg('<rect style="fill:url(https://assets.example/ink)"/>'), /style/],
  ['entity in attribute', svg('<rect fill="&#35;abc"/>'), /text or code/],
  ['entity in content', svg('<g>&amp;</g>'), /text or code/],
  ['entity declaration', '<!DOCTYPE svg [<!ENTITY ink "blue">]>' + pump, /viewBox/],
  ['plain text', svg('<g>unwanted label</g>'), /text or code/],
];
for (const [name, drawing, reason] of hostile) {
  test('rejects drawing with ' + name + ' even if unused', () => {
    assert.match(drawingProblem(drawing) ?? '', reason);
    const input = { ...plan(), drawings: { pump, extra: drawing } };
    rejects(input, /Drawing "extra"/);
    rejects(input, reason);
  });
}

const sized = (size: number) => {
  const shape = svg('<rect width="1" height="1"/>');
  return shape.padEnd(size);
};
test('plans accept exactly 9,000 characters per drawing and reject larger inputs', () => {
  valid({ ...plan(), drawings: { pump: sized(9000) } });
  for (const length of [9001, 1_000_000])
    malformed({ ...plan(), drawings: { pump: sized(length) } }, 'drawings.pump');
});

for (const [name, drawing] of [
  ['nested SVG', svg(pump)],
  ['two roots', pump + pump],
]) {
  test(name + ' is refused', () => {
    assert.ok(drawingProblem(drawing));
    rejects({ ...plan(), drawings: { pump: drawing } }, /Drawing "pump"/);
  });
}
test('drawingProblem applies the 9,000-character bound enforced by its callers', () => {
  assert.ok(drawingProblem(sized(100_000)));
});
test('inherited keys cannot supply drawings', () => {
  rejects({ ...withBlock({ type: 'picture', drawing: 'constructor' }), drawings: {} }, /missing/);
});
for (const [name, entry] of [
  ['card', null],
  ['move', { ...card, moves: [null] }],
] as const) {
  test('rejects a null ' + name, () => {
    malformed(withBlock({ ...board, cards: [entry] }));
  });
}
test('bounds normalization of deeply nested malformed JSON', () => {
  let raw: unknown = null;
  for (let i = 0; i < 6000; i++) raw = [raw];
  malformed(raw);
  assert.match(storyboardProblems(raw, []).problems[0], /12 levels/);
  assert.ok(drawingProblem(svg('<g><circle></g></circle>')));
});
