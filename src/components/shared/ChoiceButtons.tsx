import { GREYED_CLASS, reasonTitle } from "./greyed";

export function ChoiceButtons<T extends string>({ options, value, onChange }: {
  options: { value: T; label: string; reason?: string | null }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex gap-2" role="group">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          disabled={!!o.reason}
          {...reasonTitle(o.reason)}
          onClick={() => onChange(o.value)}
          className={`flex-1 py-1.5 rounded-lg text-xs font-medium transition-colors ${GREYED_CLASS} ${
            o.value === value ? "bg-(--t-accent) text-(--t-on-accent)"
            : "bg-(--t-bg-elevated) text-(--t-text-muted) hover:text-(--t-text-primary)"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
