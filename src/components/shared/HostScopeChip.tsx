interface Props {
  label: string;
  title: string;
  className?: string;
}

/** Marks an object that is limited to some hosts. */
export function HostScopeChip({ label, title, className = "" }: Props) {
  return (
    <span className={`text-3xs px-1 py-0.5 rounded font-medium leading-none bg-amber-500/15 text-amber-400 ${className}`.trim()} title={title}>
      {label}
    </span>
  );
}
