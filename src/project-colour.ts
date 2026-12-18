import {
  contrastRatio,
  normaliseHex,
  readableOnWhite,
  suggestReadableColour,
} from '../shared/appearance';

/** An empty field follows the workspace theme. An invalid value must never clear a saved colour. */
export function checkProjectColour(input: string) {
  if (!input.trim()) return { valid: true, colour: null, message: 'Uses the company theme.' };
  const colour = normaliseHex(input);
  if (!colour) return { valid: false, colour: null, message: 'Enter a colour like #0F6E6A.' };
  if (!readableOnWhite(colour)) {
    const suggestion = suggestReadableColour(colour);
    return {
      valid: false,
      colour,
      suggestion,
      message: 'Too light for white text. Try ' + suggestion,
    };
  }
  return {
    valid: true,
    colour,
    message: 'Readable: white text passes ' + contrastRatio(colour, '#FFFFFF').toFixed(1) + ' : 1',
  };
}
