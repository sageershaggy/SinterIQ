// Burn in the demo, captions and disclosure. Untrusted text is never an ASS tag or a filter.
function time(seconds) {
  const n = Math.round(seconds * 100);
  return (
    '0:00:' + String(Math.floor(n / 100)).padStart(2, '0') + '.' + String(n % 100).padStart(2, '0')
  );
}
const navy = '29190E',
  ink = '382414',
  teal = 'C4E85F',
  gold = '58DAFF',
  muted = 'DDD2C3';
export function artwork(input, timeline, summary, end) {
  let result =
    '[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Main,DejaVu Sans,52,&H00FFFFFF,&H00FFFFFF,&H0029190E,&H0029190E,0,0,0,0,100,100,0,0,1,0,0,5,80,80,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
  const event = (a, b, layer, body) => {
    result += 'Dialogue: ' + layer + ',' + time(a) + ',' + time(b) + ',Main,,0,0,0,,' + body + '\n';
  };
  function label(a, b, y, text, size = 52, colour = 'FFFFFF', bold = false) {
    const safe = text
      .replace(/[{}\\\x00-\x1f]/g, ' ')
      .replace(/\S{29,}/gu, (w) => w.match(/.{1,22}/gu).join(' '));
    event(
      a,
      b,
      1,
      '{\\pos(540,' + y + ')\\fs' + size + '\\c&H' + colour + '&\\b' + Number(bold) + '}' + safe,
    );
  }
  function box(a, b, y, h, colour = navy) {
    event(
      a,
      b,
      0,
      '{\\an7\\pos(48,' + y + ')\\c&H' + colour + '&\\p1}m 0 0 l 984 0 984 ' + h + ' 0 ' + h,
    );
  }
  const [, chat, advisor, close] = timeline.map((t) => t.at);
  for (const t of timeline) {
    const offset = t.id === 's3' ? summary : t.at;
    if (t.id === 's1' || t.id === 's4') {
      box(t.at, t.end, 135, 105);
      label(
        t.at,
        t.end,
        188,
        t.id === 's1' ? 'Customer   ·   Dramatisation' : 'Advisor   ·   Dramatisation',
        44,
        teal,
        true,
      );
    }
    for (const c of t.cues) {
      const a = offset + c.start,
        b = offset + c.end;
      box(a, b, 1390, 222);
      label(a, b, 1500, c.text, 58, 'FFFFFF', true);
    }
  }
  label(chat, summary, 168, 'INTAKE DEMO', 44, teal, true);
  label(chat, summary, 278, input.company, 52, 'FFFFFF', true);
  const messages = [
    input.takes[0].captions.join(' '),
    input.ask,
    input.sample,
    'Thank you. The team will review this.',
  ];
  for (const [i, msg] of messages.entries()) {
    const a = chat + [0, 3.4, 7.4, 11.2][i],
      y = 390 + 315 * i;
    box(a, summary, y, 285, i % 2 ? 'F7F5EE' : 'DBF9B9');
    label(a, summary, y + 52, i % 2 ? 'Demo assistant' : 'Customer', 37, ink, true);
    label(a, summary, y + 169, msg, msg.length > 75 ? 44 : 49, ink);
  }
  label(summary, advisor, 235, 'FOR TEAM REVIEW', 50, teal, true);
  label(summary, advisor, 432, 'Customer enquiry', 40, muted);
  label(summary, advisor, 596, messages[0], 49);
  label(summary, advisor, 783, 'Details supplied', 40, muted);
  label(summary, advisor, 927, input.sample, 48);
  box(summary, advisor, 1110, 213, teal);
  label(summary, advisor, 1216, input.next, 46, ink, true);
  label(close, end, 168, 'PREPARED FOR', 40, teal, true);
  label(close, end, 310, input.company, 54, 'FFFFFF', true);
  label(close, end, 735, 'Humaira Khan  ·  Sales Manager', 50, 'FFFFFF', true);
  label(close, end, 818, 'Innovista Digital Solutions', 45, muted);
  box(close, end, 924, 181, gold);
  label(close, end, 1014, 'Reply to Humaira’s email for a 10-minute call', 53, ink, true);
  label(close, end, 1212, 'humaira@innovistadigi.com', 48);
  label(close, end, 1280, 'innovistadigi.com', 44, muted);
  label(close, end, 1680, 'Dramatisation  ·  Illustrative chat', 38, muted);
  label(close, end, 1740, 'AI actors and narration  ·  Nika, AI Studio', 38, muted);
  return result;
}
