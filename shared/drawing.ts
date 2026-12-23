/* Used by the app and by the video service, so it needs nothing else. */
const tags = new Set(
  'svg g path rect circle ellipse line polyline polygon defs linearGradient radialGradient stop clipPath'.split(
    ' ',
  ),
);
const attributes = new Set(
  'viewBox xmlns d x y width height rx ry cx cy r x1 y1 x2 y2 points transform fill stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray opacity fill-opacity stroke-opacity fill-rule clip-rule id offset stop-color stop-opacity gradientUnits gradientTransform clip-path'.split(
    ' ',
  ),
);
/** A drawing may only hold plain shapes. Anything else refuses the whole drawing. */
export function drawingProblem(svg: string): string | null {
  if (svg.length > 9000) return 'must be at most 9,000 characters';
  if (!/^\s*<svg\s[^<>]*viewBox="[\d.\s-]+"[^<>]*>[\s\S]*<\/svg>\s*$/.test(svg))
    return 'must be one <svg> with a viewBox';
  const stack: string[] = [];
  let root = false;
  let offset = 0;
  for (const match of svg.matchAll(/<\/?([A-Za-z]+)((?:\s+[A-Za-z][\w:-]*="[^"<>&]*")*)\s*\/?>/g)) {
    const [whole, name, list] = match;
    if (svg.slice(offset, match.index).trim())
      return 'holds text or code that is not a plain shape';
    offset = match.index! + whole.length;
    if (whole.startsWith('</')) {
      if (list || whole.endsWith('/>') || stack.pop() !== name) return 'has unbalanced tags';
      continue;
    }
    if (name === 'svg') {
      if (root || stack.length) return 'must have a single svg root';
      root = true;
    } else if (!stack.length) return 'has shapes outside the svg root';
    if (!whole.endsWith('/>')) stack.push(name);
    if (!tags.has(name!)) return `uses <${name}>, which is not allowed`;
    for (const [, key, value] of list!.matchAll(/([A-Za-z][\w:-]*)="([^"]*)"/g)) {
      if (!attributes.has(key!)) return `uses ${key}, which is not allowed`;
      if (key !== 'xmlns' && /url\((?!#[\w-]+\))|:|\/\//i.test(value!))
        return `has a link in ${key}`;
    }
  }
  if (svg.slice(offset).trim()) return 'holds text or code that is not a plain shape';
  return stack.length || !root ? 'has unbalanced tags' : null;
}
