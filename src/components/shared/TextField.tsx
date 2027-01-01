import type { ReactNode } from "react";
import { formIdentifierProps, formInputClass, formInputStyle, formLabelClass, formLabelStyle } from "@/components/shared/Panel";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <span className={formLabelClass} style={formLabelStyle}>{label}</span>
      {children}
    </div>
  );
}

export function TextField({ label, value, onChange, secret, autoFocus, placeholder, ...data }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  secret?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
} & { [data: `data-${string}`]: string | boolean | undefined }) {
  return (
    <label className="block">
      <span className={formLabelClass} style={formLabelStyle}>{label}</span>
      <input
        {...data}
        type={secret ? "password" : "text"}
        autoComplete={secret ? "new-password" : "off"}
        {...formIdentifierProps}
        autoFocus={autoFocus}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={formInputClass}
        style={formInputStyle}
      />
    </label>
  );
}
