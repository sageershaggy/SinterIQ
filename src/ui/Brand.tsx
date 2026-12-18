export function Brand({
  compact = false,
  product = 'IMT',
  logo = false,
}: {
  compact?: boolean;
  product?: string;
  logo?: boolean;
} = {}) {
  return (
    <div className={'brand' + (compact ? ' is-compact' : '')}>
      {logo ? (
        <img
          alt=""
          width={36}
          height={36}
          style={{ objectFit: 'contain' }}
          src="/api/workspace/logo"
        />
      ) : (
        <span className="brand-mark" aria-hidden="true">
          <span className="brand-bar" />
          <span className="brand-bar" />
          <span className="brand-bar" />
        </span>
      )}
      <div>
        <strong>{product}</strong>
        {!compact && <small>INNOVISTA MARKETING TOOL</small>}
      </div>
    </div>
  );
}
