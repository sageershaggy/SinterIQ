import type { VoiceKitFlags } from '../shared/brand-voice';

export function VoiceWarnings({ flags }: { flags?: VoiceKitFlags | null }) {
  if (!flags || !(flags.removed_banned_phrases.length || flags.flagged_numbers.length)) return null;
  return (
    <div role="status">
      {flags.removed_banned_phrases.length > 0 && (
        <p>Removed banned phrases — {flags.removed_banned_phrases.join(', ')}</p>
      )}
      {flags.flagged_numbers.length > 0 && (
        <p>Verify these numbers before sending — {flags.flagged_numbers.join(', ')}</p>
      )}
    </div>
  );
}
