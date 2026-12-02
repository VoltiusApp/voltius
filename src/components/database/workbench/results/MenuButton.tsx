// Dense toolbar button that opens a menu below itself.
import { useRef } from "react";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/shared/ContextMenu";
import { ToolButton, type ToolButtonProps } from "./ToolButton";

export interface MenuButtonProps extends Omit<ToolButtonProps, "onClick" | "chevron"> {
  items: ContextMenuItem[];
}

export function MenuButton({ items, ...button }: MenuButtonProps) {
  const menu = useContextMenu();
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <ToolButton
        ref={ref}
        chevron
        aria-haspopup="menu"
        aria-expanded={menu.pos !== null}
        {...button}
        onClick={() => {
          if (menu.pos) return menu.close();
          const rect = ref.current?.getBoundingClientRect();
          if (rect) menu.openAt(rect);
        }}
      />
      {menu.pos && <ContextMenu items={items} pos={menu.pos} onClose={menu.close} />}
    </>
  );
}
