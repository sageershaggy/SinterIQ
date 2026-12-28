import { FlowValidationError, type FlowAssembly } from './flow-kit.ts';

type Take = FlowAssembly['takes'][number];
// 10 ms mono windows. Search near each phrase's share of the spoken words for a pause.
// Editors can supply exact source times when the delivery runs across a caption break.
export function captionTiming(take: Take, pcm: Int16Array, frames: number) {
  const level: number[] = [];
  for (let i = 0; i + 480 <= pcm.length; i += 480) {
    let sum = 0;
    for (let j = i; j < i + 480; j++) sum += pcm[j] ** 2;
    level.push(Math.sqrt(sum / 480));
  }
  const threshold = Math.max(40, Math.max(...level) * 0.055);
  const first = level.findIndex((v) => v >= threshold);
  let end = level.length;
  while (end && level[end - 1] < threshold) end--;
  if (first < 0 || end - first < 20) throw new FlowValidationError('No speech');
  const length = frames / 30;
  const last = take.last === undefined ? Math.min(length, end / 100) : take.last - take.in;
  const words = take.captions.map((c) => c.split(/\s+/).length);
  const total = words.reduce((a, b) => a + b);
  const starts =
    take.starts?.map((s) => s - take.in) ??
    words.map((_, i) => {
      if (!i) return first / 100;
      const expected = first + ((end - first) * words.slice(0, i).reduce((a, b) => a + b)) / total;
      // Keep adjacent captions from snapping to the same pause in a three-part read.
      const radius =
        (end - first) * Math.min(0.22, (Math.min(words[i - 1], words[i]) / total) * 0.49);
      let best = expected,
        score = Infinity;
      for (let j = first + 10; j < end - 10; j++) {
        if (level[j] < threshold || level[j - 1] >= threshold) continue;
        let gap = 1;
        while (gap < 25 && level[j - gap - 1] < threshold) gap++;
        const cost = Math.abs(expected - j) - Math.min(18, gap) * 1.5;
        if (gap >= 4 && Math.abs(expected - j) < radius && cost < score) {
          score = cost;
          best = j;
        }
      }
      return best / 100;
    });
  if (
    last > length + 0.001 ||
    starts.length !== words.length ||
    starts.some((s, i) => s < 0 || s >= (starts[i + 1] ?? last))
  )
    throw new FlowValidationError('Invalid marks');
  return take.captions.map((text, i) => ({
    text,
    start: Math.max(0, starts[i] - 0.05),
    end: i + 1 < starts.length ? starts[i + 1] - 0.05 : Math.min(length, last + 0.45),
  }));
}
