import { cloneElement, useId, type ReactElement, type AriaAttributes } from 'react';
export function FormField({
  label,
  children,
  error,
  hint,
}: {
  label: string;
  children: ReactElement<AriaAttributes & { id?: string }>;
  error?: string;
  hint?: string;
}) {
  const generated = useId();
  const id = children.props.id ?? generated;
  return (
    <div className="ui-field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, {
        id,
        'aria-invalid': !!error,
        'aria-describedby': error || hint ? id + '-help' : undefined,
      })}
      {(error || hint) && (
        <small id={id + '-help'} role={error ? 'alert' : undefined}>
          {error || hint}
        </small>
      )}
    </div>
  );
}
