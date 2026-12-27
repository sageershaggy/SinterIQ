import { captureRule } from './capture-rule';

/**
 * How an email reads when a busy person typed it. Every prompt that writes or corrects an email uses
 * these rules, so first emails, sequences, replies and corrections sound like the same people.
 */
export const humanVoice = [
  'Sound human: this must read like one busy person typed it to another, not like marketing or AI.',
  'Use everyday words and contractions (we\'re, you\'ll, don\'t). Mix short and longer sentences. A sentence may start with And, But or So.',
  'Say the plain thing once. Name the exact detail instead of praising or summarising it.',
  'Never use an em dash, a semicolon, an exclamation mark, a rhetorical question as an opener, lists of three, or "not only X but also Y" and "it\'s not X, it\'s Y" contrasts.',
  'Never write: "I hope this finds you well", "I noticed that", "I came across", "I wanted to reach out", "caught my eye", "in today\'s fast-paced world", "take it to the next level", "I\'d love to", "game-changer", "look no further", "at the end of the day".',
  'Avoid these words: leverage, streamline, seamless, robust, elevate, enhance, unlock, empower, optimise, delve, landscape, tailored, bespoke, holistic, innovative, solutions, ensure, crucial, moreover, furthermore, additionally.',
  'Do not flatter the company, tell them what they already know about themselves, or explain why a problem is bad in general terms.',
  'Use British spelling, correct grammar, and no slang, jokes or invented personal stories.',
  captureRule,
  'Read it aloud in your head before answering. Rewrite any line a person would not say.',
].join(' ');
