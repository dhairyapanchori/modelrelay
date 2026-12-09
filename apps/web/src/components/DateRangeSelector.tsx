import type { ObservabilityRange } from '@modelrelay/contracts';

export interface DateRangeSelectorProps {
  value: ObservabilityRange;
  onChange: (next: ObservabilityRange) => void;
}

const RANGES: Array<{ value: ObservabilityRange; label: string }> = [
  { value: '24h', label: '24 Hours' },
  { value: '7d', label: '7 Days' },
  { value: '30d', label: '30 Days' },
];

export function DateRangeSelector({ value, onChange }: DateRangeSelectorProps) {
  return (
    <div className="range-selector" role="group" aria-label="Time range selector">
      {RANGES.map((item) => (
        <button
          key={item.value}
          type="button"
          className={`range-btn ${value === item.value ? 'active' : ''}`}
          aria-pressed={value === item.value}
          onClick={() => {
            onChange(item.value);
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
