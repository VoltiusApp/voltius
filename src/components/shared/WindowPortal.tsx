import { createPortal } from "react-dom";
import { useWindowDocument } from "@/stores/workspaceWindowScope";

/** Keep body-level overlays in the same native window as their trigger. */
function WindowPortal({ children, container }: { children: React.ReactNode; container: Element | DocumentFragment }) {
  const doc = useWindowDocument();
  return createPortal(children, container === document.body ? doc.body : container);
}

export function createWindowPortal(children: React.ReactNode, container: Element | DocumentFragment, key?: string | null) {
  return <WindowPortal key={key} container={container}>{children}</WindowPortal>;
}
