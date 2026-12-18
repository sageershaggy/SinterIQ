import { Sparkles } from 'lucide-react';
import { isNew, type NewFeature } from '../../shared/whats-new';

export function NewBadge({ feature }: { feature: NewFeature }) {
  if (!isNew(feature)) return null;
  return (
    <span className="new-badge" aria-label="New feature">
      <Sparkles size={12} aria-hidden="true" />
      New
    </span>
  );
}
