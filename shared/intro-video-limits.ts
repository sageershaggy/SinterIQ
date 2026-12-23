// Imported directly by the isolated video service as well as IMT.
export const videoLimits = {
  approved: 90,
  personAndTitle: 158,
  company: 120,
  sentence: 300,
  minSentences: 2,
  maxSentences: 8,
  line: 200,
  email: 254,
  also: 240,
} as const;

/** How long a video may be, in seconds. The five scenes do not fit in less, or fill more. */
export const videoLength = { min: 45, max: 120, gap: 15, usual: [60, 90] } as const;
export type VideoSeconds = readonly [number, number];
export function lengthProblem([min, max]: VideoSeconds) {
  if (min < videoLength.min || max > videoLength.max)
    return `Choose between ${videoLength.min} and ${videoLength.max} seconds.`;
  return max - min < videoLength.gap
    ? `Leave at least ${videoLength.gap} seconds between the shortest and longest.`
    : '';
}
/** The narrator speaks about 2.4 words a second, pauses included. */
export const spokenRange = ([min, max]: VideoSeconds) =>
  [Math.round(min * 2.4), Math.round(max * 2.4)] as const;
