import { useState } from 'react';
import type { Choice } from '../../server/assistant/followups';

export function ChoiceCard({
  question,
  disabled,
  onAnswer,
}: {
  question: Choice;
  disabled: boolean;
  onAnswer: (ids: string[]) => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  return (
    <fieldset className="assistant-choices" disabled={disabled}>
      <legend>{question.question}</legend>
      <div className="assistant-options">
        {question.options.slice(0, 50).map(({ id, label }) =>
          question.multi ? (
            <label key={id}>
              <input
                type="checkbox"
                checked={picked.includes(id)}
                onChange={(e) => {
                  setPicked(e.target.checked ? [...picked, id] : picked.filter((i) => i !== id));
                }}
              />
              {label}
            </label>
          ) : (
            <button
              type="button"
              className="button secondary small"
              key={id}
              onClick={() => onAnswer([id])}
            >
              {label}
            </button>
          ),
        )}
      </div>
      {question.multi && (
        <button
          type="button"
          className="button primary small"
          disabled={!picked.length}
          onClick={() => onAnswer(picked)}
        >
          Prepare for {picked.length} selected
        </button>
      )}
    </fieldset>
  );
}
