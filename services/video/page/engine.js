/* Draws one video from window.VIDEO = {timing, storyboard, company, sender}. Every frame depends only on seek(t).
   All words go in as text, never as HTML. Drawings are cleaned by the app before they get here. */
const { timing, storyboard, company, sender } = VIDEO;
const S = timing.scenes, $ = (id) => document.getElementById(id);
const clamp = (x) => Math.max(0, Math.min(1, x));
const out = (x) => 1 - (1 - x) ** 3, io = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const mix = (a, b, x) => a + (b - a) * x;
let now = 0, fitting = false;
/** While the size is chosen, text that changes is measured at its longest. */
const longest = (...texts) => texts.filter(Boolean).sort((a, b) => b.length - a.length)[0];
const go = (from, length = 0.5, ease = out) => ease(clamp((now - from) / length));
const effects = [], clicks = [], problems = [];
const every = (f) => effects.push(f);

function el(tag, cls, text, ...children) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  e.append(...children.filter(Boolean));
  return e;
}
/** Cue 2.5 is halfway through the second sentence of the scene. */
function cue(scene, c, other) {
  if (c === undefined || c === null) return other;
  const lines = S[scene].lines, i = Math.max(0, Math.min(lines.length - 1, Math.floor(c) - 1));
  return mix(lines[i].start, lines[i].end, clamp(c - 1 - i));
}
function show(e, from, { y = 30, x = 0 } = {}) {
  every(() => {
    const a = go(from);
    e.style.opacity = a;
    e.style.transform = `translate(${x * (1 - a)}px,${y * (1 - a)}px)`;
  });
  return e;
}
const tickIcon = () => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  s.setAttribute('viewBox', '0 0 24 24'); u.setAttribute('href', '#tick'); s.append(u);
  return s;
};
/** A drawing is built up part by part from `at`, so it moves while the voice speaks. */
function drawing(name, at = 0) {
  const photos = company?.photos ?? {};
  if (Object.hasOwn(photos, name)) {
    const frame = el('div', 'art photo'), i = el('img');
    i.src = photos[name]; i.dataset.photo = name; frame.append(i);
    // A slow move keeps a still photo alive.
    every(() => (i.style.transform = `scale(${1.04 + 0.07 * io(clamp((now % 14) / 14 < 0.5 ? (now % 14) / 7 : 2 - (now % 14) / 7))})`));
    return frame;
  }
  const drawings = storyboard.drawings ?? {};
  if (!Object.hasOwn(drawings, name) || typeof drawings[name] !== 'string') {
    problems.push(`The drawing "${name}" is missing.`);
    return null;
  }
  const code = drawings[name];
  const s = new DOMParser().parseFromString(code.includes('xmlns=') ? code : code.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"'), 'image/svg+xml').documentElement;
  if (s.nodeName !== 'svg') { problems.push(`The drawing "${name}" could not be read.`); return null; }
  s.setAttribute('class', 'art'); s.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  // The drawing's own background goes on to the edges of its place, so it does not sit between grey bars.
  const ground = s.firstElementChild?.getAttribute('fill');
  if (/^#[a-f\d]{3,6}$/i.test(ground ?? '')) s.style.background = ground;
  const art = document.importNode(s, true);
  let parts = [...art.children].slice(1);
  if (parts.length === 1 && parts[0].nodeName === 'g') parts = [...parts[0].children];
  const step = Math.min(0.16, 1.6 / Math.max(1, parts.length));
  parts.forEach((part, i) => {
    const full = Number(part.getAttribute('opacity') ?? 1);
    every(() => (part.style.opacity = (Number.isFinite(full) ? full : 1) * go(at + 0.15 + i * step, 0.35)));
  });
  return art;
}
function button(text, done, at, next) {
  const b = el('div', 'button', text), words = [text, done, at];
  if (at) {
    clicks.push({ b, at });
    if (next) clicks.push({ b, at: next.at });
    every(() => {
      // Once the first press is done, the same button asks for the next one.
      const second = next && now > Math.min(at + 1.6, next.at - 1.2), pressed = now > (second ? next.at : at);
      const [text, done, when] = second ? [next.text, next.done, next.at] : words;
      b.textContent = fitting ? longest(...words.slice(0, 2), next?.text, next?.done) : pressed && done ? done : text;
      b.style.background = pressed && done ? 'var(--ok)' : ''; b.style.color = pressed && done ? '#fff' : '';
      b.style.transform = `scale(${1 - 0.04 * Math.max(0, 1 - Math.abs(now - when) / 0.14)})`;
    });
  }
  return b;
}
/** Text that is written while the voice speaks. The full text keeps its place, so nothing jumps. */
function typed(e, text, at) {
  const a = el('span'), b = el('span'); b.style.opacity = 0; e.append(a, b);
  every(() => { const n = Math.max(0, Math.floor((now - at) * 38)); a.textContent = text.slice(0, n); b.textContent = text.slice(n); });
  return e;
}
/** Words of a message that light up when the record takes them over. */
function marked(text, marks) {
  const e = el('div'); let from = 0;
  for (const m of marks.map((x) => ({ ...x, i: text.indexOf(x.text) })).sort((a, b) => a.i - b.i)) {
    if (m.i < from) continue;
    const word = el('span', 'lit', m.text); from = m.i + m.text.length;
    e.append(text.slice(e.textContent.length, m.i), word);
    every(() => (word.style.background = `color-mix(in srgb,var(--accent) ${45 * go(m.at, 0.25)}%,transparent)`));
  }
  e.append(text.slice(from));
  return e;
}
const title = (b) => b.title && el('h2', '', b.title);
const status = (b) => b.status && el('div', 'pill ' + (b.status_kind === 'good' ? 'good' : ''), b.status);

const blocks = {
  chat(b, at, T) {
    const inner = el('div'), box = el('div', 'talk', null, inner), times = [];
    for (const m of b.messages) {
      const e = el('div', 'bubble' + (m.from === 'business' ? ' out' : ''));
      if (m.drawing) e.append(drawing(m.drawing, T(m.at, at)) ?? '');
      if (m.file) e.append(el('div', 'file', null, el('i', '', /\.(jpe?g|png|heic|webp)$/i.test(m.file) ? 'IMG' : 'PDF'), el('span', '', m.file)));
      if (m.text) e.append(marked(m.text, (m.marks ?? []).map((x) => ({ ...x, at: T(x.at) }))));
      times.push(T(m.at, at)); show(e, times.at(-1)); inner.append(e);
    }
    every(() => {
      let up = 0;
      [...inner.children].forEach((e, i) => (up = mix(up, Math.max(0, e.offsetTop + e.offsetHeight + 30 - box.clientHeight), go(times[i] - 0.1))));
      inner.style.transform = `translateY(${-up}px)`;
    });
    return el('div', 'block chat' + (b.phone ? ' phone' : ''), null, el('div', 'bar', b.title, b.subtitle && el('div', 'small', b.subtitle)), box);
  },
  record(b, at, T) {
    const rows = el('div', 'rows');
    for (const r of b.rows) {
      const v = el('b', '', r.value), row = el('div', '', null, el('span', '', r.label), v);
      // What this row says over time. The last one that has begun is shown.
      const says = [{ value: r.value, flag: r.flag, at: T(r.at, at), lit: r.at }, ...(r.changes ?? []).map((c) => ({ ...c, at: T(c.at), lit: 1 }))].sort((a, b) => a.at - b.at);
      every(() => {
        const s = says.findLast((x) => now >= x.at) ?? says[0];
        v.textContent = fitting ? longest(...says.map((x) => x.value)) : s.value; v.style.opacity = go(s.at); row.className = s.flag ? 'flag' : '';
        row.style.background = s.flag ? '' : `color-mix(in srgb,var(--accent) ${s.lit ? 26 * go(s.at, 0.2) * (1 - go(s.at + 1.1, 0.5)) : 0}%,#fff)`;
      });
      rows.append(row);
    }
    const p = b.drawing && drawing(b.drawing, at); if (p) p.classList.add('picture');
    const pill = status(b);
    // Once the last missing detail is filled in, the warning goes. What is left is a person's approval.
    const flagged = b.rows.filter((r) => r.flag || r.changes?.some((c) => c.flag)), last = flagged.map((r) => r.changes?.at(-1));
    const filled = last.length && last.every((c) => c && !c.flag) ? Math.max(...last.map((c) => T(c.at))) : Infinity;
    if (pill && b.status_done) every(() => {
      const on = now >= T(b.status_at, S.at(-1).end), ready = !on && now >= filled;
      pill.textContent = fitting ? longest(b.status, b.status_done, 'Ready to approve') : on ? b.status_done : ready ? 'Ready to approve' : b.status;
      pill.className = 'pill' + (on || ready || b.status_kind === 'good' ? ' good' : '');
    });
    return el('div', 'block', null, pill, title(b), p, rows, b.button && button(b.button, b.button_done, T(b.button_at), b.next_button && { text: b.next_button, done: b.next_done, at: T(b.next_at) }));
  },
  checklist(b, at, T) {
    return el('div', 'block list', null, title(b), ...b.items.map((i) => {
      const t = T(i.at, at), k = el('div', 'tick', null, i.missing ? null : tickIcon()), e = el('div', 'item', null, k, el('span', '', i.text));
      every(() => {
        const on = go(t, 0.25);
        k.style.borderColor = on > 0.1 ? (i.missing ? '#f79009' : 'var(--ok)') : '';
        k.style.background = i.missing ? '' : `rgba(6,118,71,${on})`; k.style.color = on > 0.1 ? '#fff' : 'transparent';
        k.style.transform = `scale(${1 + 0.18 * Math.sin(Math.PI * on)})`;
      });
      return e;
    }), b.note && show(el('div', 'flag item', b.note), T(b.note_at, at)));
  },
  table(b, at, T) {
    const body = el('tbody');
    for (const r of b.rows) body.append(show(el('tr', r.flag ? 'flag' : '', null, ...r.cells.map((c) => el('td', '', c))), T(r.at, at)));
    return el('div', 'block', null, title(b), el('table', '', null, el('thead', '', null, el('tr', '', null, ...b.columns.map((c) => el('th', '', c)))), body));
  },
  board(b, at, T) {
    const columns = b.lanes.map((n) => el('div', 'lane', null, el('span', '', n))), lanes = el('div', 'lanes', null, ...columns), cards = b.cards.map((c) => el('div', 'moving', c.text));
    lanes.append(...cards);
    every(() => {
      const place = (n) => columns[Math.min(columns.length, Math.max(1, n)) - 1].offsetLeft, w = columns[0].offsetWidth;
      let top = Math.max(...columns.map((c) => c.firstChild.offsetTop + c.firstChild.offsetHeight)) + 16;
      cards.forEach((e, i) => {
        const c = b.cards[i]; let x = place(c.lane);
        for (const m of c.moves ?? []) x = mix(x, place(m.lane), go(T(m.at, at), 0.8, io));
        e.style.width = w - 24 + 'px'; e.style.left = 12 + x + 'px'; e.style.top = top + 'px'; e.style.opacity = go(T(c.at, at));
        top += e.offsetHeight + 20;
      });
    });
    return el('div', 'block', null, title(b), lanes);
  },
  calendar(b, at, T) {
    return el('div', 'block', null, title(b), el('div', 'days', null, ...b.days.map((d) => el('div', 'day', null, el('div', '', d.name), ...d.slots.map((s) => {
      const e = el('div', 'slot' + (s.new ? ' new' : ''), s.text); return s.at ? show(e, T(s.at, at)) : e;
    })))), b.button && button(b.button, b.button_done, T(b.button_at)));
  },
  form(b, at, T) {
    return el('div', 'block', null, title(b), ...b.fields.map((f) => el('div', '', null, el('div', 'small', f.label), typed(el('div', 'field'), f.value, T(f.at, at)))), b.button && button(b.button, b.button_done, T(b.button_at)));
  },
  document(b, at, T) {
    const text = el('div', 'paper');
    return el('div', 'block', null, status(b), title(b), b.to && el('div', 'small', b.to), b.written_at ? typed(text, b.text, T(b.written_at)) : el('div', 'paper', b.text), b.button && button(b.button, b.button_done, T(b.button_at)));
  },
  website(b, at, T) {
    const p = b.drawing && drawing(b.drawing, at); if (p) p.classList.add('picture');
    return el('div', 'block browser', null, el('div', 'tabbar', null, el('i'), el('i'), el('span', '', b.title)), el('div', 'page', null, el('h2', '', b.heading), b.text && el('div', '', b.text), p,
      b.tiles && el('div', 'tiles', null, ...b.tiles.map((t) => show(el('div', 'tile', t.text), T(t.at, at)))), b.button && button(b.button, b.button_done, T(b.button_at))));
  },
  quote(b) {
    return el('div', 'block', null, b.title && el('div', 'small', b.title), el('div', 'quote', b.text), b.source && el('div', 'small', b.source));
  },
  decision(b, at, T) {
    const picks = b.options.map((o, i) => (i + 1 === b.chosen ? button(o, b.button_done, T(b.chosen_at)) : el('div', 'option', o)));
    return el('div', 'block', null, status(b), title(b), b.text && el('div', '', b.text), el('div', '', null, ...picks.map((p) => ((p.style.marginTop = '.5em'), (p.style.textAlign = 'center'), p))));
  },
  chart(b, at, T) {
    const top = Math.max(...b.bars.map((x) => x.value), 1);
    return el('div', 'block', null, title(b), el('div', 'bars', null, ...b.bars.map((x) => {
      const i = el('i'), t = T(x.at, at); i.style.height = (62 * x.value) / top + '%'; every(() => (i.style.transform = `scaleY(${go(t, 0.8)})`));
      return el('div', '', null, el('b', '', x.shown ?? String(x.value)), i, el('span', 'small', x.label));
    })));
  },
  notice(b) {
    return el('div', 'block hug', null, b.title && el('div', 'small', b.title), el('h2', '', b.text));
  },
  picture(b, at) {
    const p = drawing(b.drawing, at); if (p) p.classList.add('picture');
    return el('div', 'block bare', null, p, b.text && el('div', 'item', b.text));
  },
  shop(b, at, T) {
    const f = el('div', 'front', null, el('h3', '', b.title), el('div', 'shutter'), el('div', 'door'));
    if (b.sign) {
      const s = el('div', 'sign', b.sign), t = T(b.sign_at, at); f.append(s);
      every(() => { const d = Math.max(0, now - t); s.style.opacity = go(t); s.style.transform = `translateY(${-40 * (1 - go(t))}px) rotate(${Math.sin(d * 5) * 5 * Math.exp(-d * 1.3)}deg)`; });
    }
    return el('div', 'block bare shop', null, f);
  },
  prepared() {
    const e = el('div', 'block prepared hug' + (company.logo_light ? ' dark' : ''), null, el('span', 'small', 'Prepared for'));
    if (company.logo) { const i = el('img'); i.src = company.logo; e.append(i); }
    // Without a name to show, their logo says it.
    if (company.name && !(company.logo && company.name === 'your team')) e.append(el('h2', '', company.name));
    return e;
  },
};

const stage = $('stage'), scenes = [], pages = [];
storyboard.scenes.forEach((scene, n) => {
  const box = el('div', 'scene'), T = (c, other) => cue(n, c, other);
  stage.append(box); scenes.push(box);
  if (scene.kind === 'who') {
    box.classList.add('card-scene');
    const line = S[n].lines[0], logo = el('img'); logo.src = sender.logo;
    const who = el('div', '', null, show(logo, S[n].start + 0.35)), slab = el('div'); who.id = 'who'; slab.id = 'slab';
    sender.facts.slice(0, 2).forEach((f, i) => who.append(show(el('p', '', f), mix(line.start, line.end, 0.28 + 0.16 * i))));
    every(() => (slab.style.transform = `translateX(${mix(900, 0, go(S[n].start + 0.1, 0.9))}px)`));
    box.append(slab, who);
    scene.steps.forEach((s, i) => { const w = show(el('div', 'way', null, el('b', '', s.title), el('br'), s.text), line.end - 1.4 + i * 0.7, { y: 0, x: 120 }); w.style.left = 1290 - i * 62 + 'px'; w.style.top = 150 + i * 232 + 'px'; box.append(w); });
    return;
  }
  if (scene.kind === 'call') {
    box.classList.add('card-scene');
    const [a, b] = S[n].lines, turn = b.start - 0.2, get = el('div', '', null, el('h1', '', scene.title || 'What you would receive')), ask = el('div', '', null, el('h1', '', 'A short call?'), el('p', '', sender.meeting));
    get.id = 'get'; ask.id = 'ask';
    scene.items.forEach((x, i) => get.append(show(el('div', 'item', null, el('div', 'tick', null, tickIcon()), el('span', '', x)), mix(a.start, a.end, 0.2 + i * 0.25))));
    ask.append(show(el('div', 'button', sender.reply), S[n].lines.at(-1).start), show(el('p', '', sender.person), S[n].lines.at(-1).start + 0.3));
    ask.lastChild.style.fontSize = '32px'; ask.lastChild.style.whiteSpace = 'pre-line';
    const logo = el('img'); logo.src = sender.logo;
    const us = el('div', '', null, logo, el('div', '', sender.website), el('div', '', sender.email), sender.also && el('small', '', sender.also)); us.id = 'us';
    // The picture the video opened with comes back, so the end is about them too.
    const opening = storyboard.scenes[0].shots?.flatMap((s) => s.blocks).map((x) => x.drawing).find(Boolean);
    const gifts = !opening ? [] : ['gift', 'gift2'].map((id) => { const g = el('div', '', null, drawing(opening, S[n].start - 3)); g.id = id; box.append(g); return g; });
    every(() => gifts.forEach((g, i) => (g.style.opacity = i ? go(turn + 0.25, 0.35) : go(S[n].start + 0.2) * (1 - go(turn, 0.25)))));
    every(() => { const k = go(turn + 0.25, 0.35); get.style.opacity = 1 - go(turn, 0.25); ask.style.opacity = k; us.style.opacity = k; });
    box.append(get, ask, us);
    return;
  }
  const shots = scene.shots.map((shot, k) => {
    const from = k ? T(shot.at) : S[n].start, page = el('div', 'shot'), grid = el('div', 'grid'), fits = [];
    grid.style.gridTemplateColumns = shot.layout.split(':').map((x) => x + 'fr').join(' ');
    const columns = shot.layout.split(':').map(() => el('div', 'column'));
    // Beside a message the details need the room, so the record goes without its picture.
    const beside = shot.blocks.some((x) => x.type === 'chat');
    for (const block of shot.blocks) {
      const b = beside && block.type === 'record' ? { ...block, drawing: undefined } : block;
      const at = T(b.at, from), e = blocks[b.type](b, k ? at : Math.max(at, 0.1), T);
      if (b.at) show(e, at); else if (n === 0 && k === 0) show(e, 0.1);
      columns[(b.column ?? 1) - 1].append(e); fits.push({ e, name: `scene ${n + 1}, shot ${k + 1}, ${b.type}${b.title ? ` "${b.title}"` : ''}` });
    }
    for (const c of columns) if ([...c.children].every((e) => e.matches('.hug'))) c.style.justifyContent = 'center';
    grid.append(...columns); page.append(grid); box.append(page); pages.push(fits);
    return { page, from };
  });
  every(() => shots.forEach((s, k) => {
    const next = shots[k + 1], x = 1950 * ((k ? 1 - go(s.from - 0.3, 0.8, io) : 0) - (next ? go(next.from - 0.3, 0.8, io) : 0));
    s.page.style.transform = `translateX(${x}px)`;
  }));
});
const cursor = $('cursor'), corner = $('corner').firstChild;
corner.src = sender.logo;
const label = $('label');
label.textContent = sender.brand + ' concept demo · Sample data';
clicks.sort((a, b) => a.at - b.at);
function place(e) { let x = e.offsetWidth * 0.6, y = e.offsetHeight * 0.6; for (; e && e !== stage; e = e.offsetParent) { x += e.offsetLeft; y += e.offsetTop; } return [x, y]; }
function moveCursor() {
  const c = clicks.find((k) => now < k.at + 0.9); if (!c || now < c.at - 1.4) return void (cursor.style.opacity = 0);
  const [x, y] = place(c.b), m = go(c.at - 1.3, 0.9, io), press = Math.max(0, 1 - Math.abs(now - c.at) / 0.14);
  cursor.style.opacity = go(c.at - 1.4, 0.25) * (1 - go(c.at + 0.6, 0.3));
  cursor.style.transform = `translate(${mix(x + 160, x, m)}px,${mix(y + 220, y, m)}px) scale(${1 - 0.18 * press})`;
}
/** A caption longer than two lines is split, and each part stays for its share of the sentence. */
function caption() {
  for (const s of S) for (const l of s.lines) {
    if (now < l.start - 0.05 || now > l.end + 0.25) continue;
    const words = l.text.split(' '), parts = Math.ceil(l.text.length / 145), size = Math.ceil(words.length / parts);
    const i = Math.min(parts - 1, Math.floor(clamp((now - l.start) / (l.end - l.start)) * parts));
    return words.slice(i * size, (i + 1) * size).join(' ');
  }
  return '';
}
window.seek = (t) => {
  now = t;
  const i = Math.max(0, S.findLastIndex((s) => t >= s.start)), plain = storyboard.scenes[i].kind !== 'demo';
  scenes.forEach((s, n) => (s.style.visibility = n === i ? 'visible' : 'hidden'));
  effects.forEach((f) => f()); moveCursor();
  $('caption').firstChild.textContent = caption();
  $('label').style.visibility = $('corner').style.visibility = plain ? 'hidden' : 'visible';
  const cut = S.slice(1).map((s) => s.start).find((x) => Math.abs(t - x) < 0.45);
  $('wipe').style.transform = `translateX(${cut === undefined ? -3000 : mix(2100, -2600, io(clamp((t - cut + 0.45) / 0.9)))}px)`;
};
/** Gives each shot the largest text that fits, never under 28 px, and says what still does not fit. */
window.ready = async () => {
  await Promise.all([...document.fonts].map((f) => f.load().catch(() => problems.push('A font could not be loaded.'))));
  await Promise.all([...document.images].map((i) => i.decode().then(() => { if (i.dataset.photo && Math.min(i.naturalWidth, i.naturalHeight * 1.5) < 420) throw 0; }).catch(() => problems.push(i.dataset.photo ? `${i.dataset.photo} is too small or cannot be shown. Use another picture.` : 'A logo could not be shown.'))));
  const available = $('corner').offsetLeft - label.offsetLeft - 24;
  if (label.scrollWidth > available) label.style.transform = 'scale(' + available / label.scrollWidth + ')';
  seek(timing.length);
  const tall = (x) => x.scrollHeight > x.clientHeight + 2, wide = (x) => x.clientWidth > 0 && x.scrollWidth > x.clientWidth + 2;
  const tight = ({ e }) => {
    const picture = e.querySelector('.picture');
    return (!e.matches('.shop') && tall(e)) || tall(e.parentElement) || [...e.querySelectorAll('.page,.lane,.slot,.day,.days')].some(tall) ||
      [e, ...e.querySelectorAll('div,h2,b,td')].some((x) => !x.closest('.front, .photo') && wide(x)) || (picture && picture.clientHeight < 195);
  };
  fitting = true;
  for (const fits of pages) {
    let f = 1.32;
    const size = () => fits.forEach(({ e }) => e.style.setProperty('--f', e.matches('.chat') ? Math.min(f, 1.3) : f)), set = () => { size(); effects.forEach((x) => x()); };
    for (set(); fits.some(tight) && f > 0.84; set()) f -= 0.04;
    // Still full: pack the crowded columns closer, and start again from the normal size.
    if (fits.some(tight)) {
      fits.filter(tight).forEach(({ e }) => e.parentElement.classList.add('tight'));
      f = 1;
      for (set(); fits.some(tight) && f > 0.84; set()) f -= 0.04;
    }
    for (const x of fits) if (tight(x)) problems.push(`Too much content: ${x.name}. Use fewer or shorter items, or give it more room.`);
  }
  fitting = false;
  seek(0);
  return problems;
};
