// Register only application constants. Keep dynamic instructions and
// documents out of inspection, including strings that mimic a trusted prefix.
const templates = new Set<string>();
export function staticInstruction(text: string) {
  templates.add(text);
  return text;
}
export function knownInstruction(text: string) {
  return templates.has(text);
}
