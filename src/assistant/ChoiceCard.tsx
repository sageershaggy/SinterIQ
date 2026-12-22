import { useId, useState } from 'react';
import type { Choice } from '../../server/assistant/followups';
import { ActionWithTip } from '../ui';

function toggle(picked: string[], id: string) {
  return picked.includes(id) ? picked.filter((item) => item !== id) : [...picked, id];
}

// Intercept radio arrows so moving focus alone never sends a choice.
export function choiceKey(key: string, index: number, question: Choice, picked: string[]) {
  const n = Math.min(50, question.options.length);
  const id = question.options[index].id;
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return { focus: (index + 1) % n };
    case 'ArrowUp':
    case 'ArrowLeft':
      return { focus: (index + n - 1) % n };
    case ' ':
      return question.multi ? { picked: toggle(picked, id) } : { answer: [id] };
    case 'Enter':
      return question.multi ? (picked.length ? { answer: picked } : {}) : { answer: [id] };
  }
}

export function ChoiceCard({
  question,
  disabled,
  onAnswer,
  onSkip,
  position = 1,
  total = 1,
}: {
  question: Choice;
  disabled: boolean;
  onAnswer: (ids: string[]) => void;
  onSkip?: () => void;
  position?: number;
  total?: number;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const group = useId();
  function answer(ids: string[]) {
    setPicked(ids);
    onAnswer(ids);
  }
  return (
    <fieldset
      className="assistant-choices"
      data-state="waiting"
      disabled={disabled}
      aria-describedby={group}
    >
      <legend>
        <span>{question.question}</span>
        {total > 1 && (
          <span>
            {position} of {total}
          </span>
        )}
      </legend>
      <div className="assistant-options">
        {question.options.slice(0, 50).map(({ id, label, fit_score }, i) => (
          <label key={id}>
            <input
              name={group}
              type={question.multi ? 'checkbox' : 'radio'}
              checked={picked.includes(id)}
              onChange={() => (question.multi ? setPicked(toggle(picked, id)) : answer([id]))}
              onKeyDown={(event) => {
                const move = choiceKey(event.key, i, question, picked);
                if (!move) return;
                event.preventDefault();
                if (move.focus !== undefined) {
                  event.currentTarget
                    .closest('fieldset')
                    ?.querySelectorAll('input')
                    [move.focus]?.focus();
                } else if (!event.repeat) {
                  if (move.picked) setPicked(move.picked);
                  if (move.answer) answer(move.answer);
                }
              }}
            />
            <span>{label}</span>
            {typeof fit_score === 'number' && (
              <span className="assistant-note">fit {fit_score}</span>
            )}
          </label>
        ))}
      </div>
      <div className="assistant-row">
        {question.multi && (
          <ActionWithTip id="assistant.choose">
            <button
              type="button"
              className="button primary small"
              disabled={!picked.length}
              onClick={() => answer(picked)}
            >
              Prepare for {picked.length} selected
            </button>
          </ActionWithTip>
        )}
        <ActionWithTip id="assistant.skip">
          <button type="button" className="button small assistant-decline" onClick={onSkip}>
            Skip
          </button>
        </ActionWithTip>
      </div>
      <p id={group} className="assistant-note">
        Pick, or type your own answer
      </p>
    </fieldset>
  );
}
