// The page supplies add(), fit() and the approved phone. Positions are fractions
// of the available demo time so shorter edits keep every action and reading hold.
function buildScreen({ type, company, lanes, demo: { screen: s }, timing: { sum } }) {
  const root = add($('#screen'), '', '');
  root.id = 'concept';
  const frames = new Set([0]);
  const tracks = [];
  const panels = [];
  function tween(start, duration, paint) {
    const a = Math.round(sum * start),
      b = Math.round(sum * (start + duration));
    for (let f = a; f <= b; f++) frames.add(f);
    tracks.push((f) => paint(seg(f, a, b)));
  }
  function enter(el, start, distance = 50) {
    tween(start, 0.036, (p) => {
      el.style.opacity = eOut(p);
      el.style.transform = 'translateY(' + (1 - eOut(p)) * distance + 'px)';
    });
  }
  function panel(start = 0) {
    const el = add(root, 'scene');
    panels.push(el);
    if (start) enter(el, start, 90);
    return el;
  }
  function name(el) {
    add(el, 'name', company);
  }
  function press(el, start) {
    const tap = add(el, 'press');
    tween(start, 0.045, (p) => {
      tap.style.opacity = Math.sin(Math.PI * p);
      tap.style.transform = 'translate(-50%,-50%) scale(' + (0.45 + eOut(p)) + ')';
    });
  }
  function write(el, value, start, duration) {
    const chars = Array.from(value);
    tween(start, duration, (p) => {
      el.textContent = chars.slice(0, Math.round(chars.length * p)).join('');
      el.classList.toggle('writing', p > 0 && p < 1);
    });
  }
  function field(el, label, value, start, duration) {
    const card = add(el, 'paper field');
    add(card, 'muted', label);
    write(add(card, 'value', value), value, start, duration);
  }
  function form(start) {
    // Cut both layers on the same frame, even if one panel was scaled to fit.
    const outgoing = panels.at(-1);
    const el = panel();
    const cut = Math.round(sum * start);
    frames.add(cut);
    tracks.push((frame) => {
      outgoing.style.visibility = frame < cut ? 'visible' : 'hidden';
      el.style.visibility = frame < cut ? 'hidden' : 'visible';
    });
    name(el);
    add(el, 'heading', 'Make an enquiry');
    const parts =
      type === 5 && s.enquiry.endsWith('?') ? s.enquiry.split(/(?<=\.)\s+(?=[^.]+$)/) : [];
    if (parts.length === 2) {
      field(el, 'Project', parts[0], start + 0.045, 0.09);
      field(el, 'Your question', parts[1], start + 0.15, 0.13);
    } else field(el, 'Your enquiry', s.enquiry, start + 0.055, 0.145);
    if (s.preference) field(el, 'Preference', s.preference, start + 0.22, 0.09);
    const button = add(el, 'action', 'Submit enquiry');
    press(button, 0.88);
    tween(0.925, 0.025, (p) => {
      button.firstChild.data = p > 0.5 ? 'Submitted for review  ✓' : 'Submit enquiry';
    });
  }
  function hero(parent, label, headline, cls = '') {
    const el = add(parent, 'hero ' + cls);
    add(el, 'eyebrow', label);
    add(el, 'headline', headline);
    return el;
  }
  function incoming(items, board) {
    const el = panel();
    name(el);
    add(el, 'heading', board ? 'Project updates' : 'Incoming details');
    items.forEach((item, i) => {
      const card = add(el, 'paper card');
      const parts = board ? [item.task] : item.detail.split(' · ');
      const tag = parts.length === 2 ? item.source + ' · ' + parts.shift() : item.source;
      const source = add(card, 'eyebrow', tag);
      fit(source, source.clientWidth, 44);
      const detail = add(card, 'value', parts.join(' · '));
      fit(detail, detail.clientWidth, 100);
      const y = i * (items.length === 3 ? 308 : 235) + 260;
      card.style.top = y + 'px';
      if (board) {
        const owner = add(card, 'muted value', item.owner + ' · ' + item.date);
        fit(owner, owner.clientWidth, 42);
      }
      const angle = board ? (i - 1) * 4 : 0;
      const start = i * (board ? 0.14 : 0.19);
      const collapse = board ? 0.46 : 0.93;
      const paint = (x, dy, scale, rotation, opacity) => {
        card.style.opacity = opacity;
        card.style.transform =
          'translate(' + x + 'px,' + dy + 'px) rotate(' + rotation + 'deg) scale(' + scale + ')';
      };
      tween(start, 0.045, (p) =>
        paint((i % 2 ? -1 : 1) * (1 - eOut(p)) * 330, 0, 1, angle, eOut(p)),
      );
      tween(collapse, 0.063, (p) => {
        if (p > 0) paint(0, (525 - y) * p * p, 1 - 0.5 * p * p, angle * (1 - p), 1 - p * p);
      });
    });
  }
  switch (type) {
    case 2:
      incoming(s.items, false);
      break;
    case 3: {
      const el = panel();
      el.style.background = 'white';
      name(el);
      const body = add(el, '');
      const cover = hero(body, 'Welcome', s.headline || 'How can we help?');
      cover.style.cssText = 'margin:32px 0;height:348px';
      fit(cover.lastChild, cover.lastChild.clientWidth, 192);
      add(body, 'eyebrow', s.services.length ? 'Our services' : 'Your enquiry');
      for (const service of s.services.length ? s.services : ['Description', 'Preferences']) {
        const row = add(body, 'paper service', service);
        row.style.background = '#f2f4f4';
      }
      const button = add(body, 'action', 'Enquire');
      press(button, 0.415);
      form(0.46);
      break;
    }
    case 4: {
      const el = panel();
      name(el);
      add(el, 'heading', s.task || 'General enquiry');
      const progress = add(el, 'progress');
      s.steps.forEach(({ label, choice }, i) => {
        const start = i * 0.228;
        const bar = add(progress, '', '', 'i');
        const row = add(el, 'paper field');
        add(row, 'muted', 'Step ' + (i + 1) + ' of 3 · ' + label);
        add(row, 'value', choice);
        enter(row, start);
        press(row, start + 0.145);
        row.style.position = 'relative';
        tween(start + 0.18, 0.01, (p) => bar.classList.toggle('filled', p > 0.5));
      });
      const done = panel(0.72);
      name(done);
      const centre = add(done, '');
      centre.style.textAlign = 'center';
      add(centre, 'done', '✓');
      add(centre, 'heading', 'Done');
      for (const step of s.steps.slice(0, 2)) add(centre, 'paper', step.choice);
      add(centre, 'muted value', 'Request pending team review');
      break;
    }
    case 5: {
      const el = panel();
      add(el, 'heading', 'Search');
      const query = [s.offer || 'Services', s.area].filter(Boolean).join(' ');
      const box = add(el, 'paper query');
      write(add(box, '', query), query, 0.015, 0.21);
      const results = add(el, '');
      enter(results, 0.245);
      add(results, 'muted value', 'Illustrative results');
      add(results, 'paper ghost');
      const result = add(results, 'paper result');
      add(result, 'value', company);
      add(result, '', s.offer || 'General enquiry');
      add(results, 'paper ghost');
      press(result, 0.526);
      form(0.57);
      break;
    }
    case 6: {
      const el = panel();
      name(el);
      add(el, 'muted value', 'Sample post');
      const post = hero(
        el,
        s.offer || 'General enquiry',
        s.headline || s.reference || 'How can we help?',
        'post',
      );
      const property = /\b(?:lettings|real estate|property|properties|apartments?|villas?)\b/i.test(
        s.offer,
      );
      if (property) {
        post.classList.add('property');
        post.prepend($('#property-art').content.cloneNode(true));
      }
      fit(post.lastChild, post.lastChild.clientWidth, property ? 175 : 355);
      if (s.reference && s.headline) {
        const reference = add(post, 'eyebrow reference', s.reference);
        fit(reference, reference.clientWidth, 54);
      }
      const reply = add(el, 'reply');
      add(reply, 'muted', 'Direct message');
      add(reply, '', s.message);
      enter(reply, 0.52, 145);
      break;
    }
    case 7: {
      const el = panel();
      name(el);
      add(el, 'heading', 'Morning inbox');
      s.tasks.forEach((task, i) => {
        const row = add(el, 'paper checklist');
        const mark = add(row, 'checkmark');
        add(row, '', task);
        tween(0.1 + (i * 0.75) / s.tasks.length, 0.038, (p) => {
          mark.textContent = p > 0.28 ? '✓' : '';
          mark.classList.toggle('ticked', p > 0.28);
          mark.style.transform = 'scale(' + (1 + 0.18 * Math.sin(Math.PI * p)) + ')';
        });
      });
      break;
    }
    case 8: {
      incoming(s.updates, true);
      const el = panel(0.517);
      name(el);
      add(el, 'heading', 'Project board');
      s.updates.forEach(({ task, owner, date }, i) => {
        const row = add(el, 'paper lane');
        add(row, 'status', lanes[i]);
        const detail = add(row, '', task);
        add(detail, 'muted', owner + ' · ' + date);
        enter(row, 0.54 + i * 0.063);
      });
      break;
    }
  }
  for (const el of panels) {
    if (el.querySelector('.name')) fit(el.querySelector('.name'), 864, 110);
    // Keep the full action visible before the tap, even with wrapping service names.
    const height = el.scrollHeight;
    if (height > root.clientHeight) el.style.zoom = String(root.clientHeight / height);
  }
  return { frames: [...frames], render: (f) => tracks.forEach((paint) => paint(f)) };
}
