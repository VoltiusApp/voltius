// Tauri's drag-region script stops mousedown on `document`, so a press on the title bar
// never reaches listeners there; <html> sees it first, after React's handlers.
export function onDocumentMouseDown(handler: (e: MouseEvent) => void): () => void {
  const root = document.documentElement;
  root.addEventListener("mousedown", handler);
  return () => root.removeEventListener("mousedown", handler);
}
