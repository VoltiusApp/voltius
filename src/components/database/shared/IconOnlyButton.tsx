import type { ComponentProps } from "react";
import { Icon } from "@iconify/react";
import { TITLE_IS_NAME } from "@/components/shared/greyed";

export function IconOnlyButton({ icon, label, size, className = "", ...rest }: Omit<ComponentProps<"button">, "children" | "title" | "aria-label"> & {
  icon: string; label: string; size: number;
}) {
  return (
    <button type="button" aria-label={label} title={label} {...TITLE_IS_NAME} className={`shrink-0 flex items-center justify-center ${className}`} {...rest}>
      <Icon icon={icon} width={size} />
    </button>
  );
}
