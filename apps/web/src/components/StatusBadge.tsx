export interface StatusBadgeProps {
  status: string;
}

export function StatusBadge({ status }: StatusBadgeProps) {
  const normalized = status.toUpperCase();
  let tone = 'neutral';
  if (normalized === 'ACTIVE' || normalized === 'CLOSED' || normalized === 'SUCCEEDED') {
    tone = 'ok';
  } else if (normalized === 'HALF_OPEN' || normalized === 'RESERVED') {
    tone = 'warn';
  } else if (
    normalized === 'SUSPENDED' ||
    normalized === 'OPEN' ||
    normalized === 'FAILED' ||
    normalized === 'REVOKED'
  ) {
    tone = 'danger';
  }

  return <span className={`badge badge-${tone}`}>{normalized}</span>;
}
