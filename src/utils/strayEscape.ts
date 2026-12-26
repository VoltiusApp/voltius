/** WebKitGTK sends an Esc keypress to whatever a closed overlay focused on keydown; xterm would type it. */
export function isStrayEscape(e: KeyboardEvent): boolean {
  return e.type === "keypress" && (e.key === "Escape" || e.charCode === 27);
}
