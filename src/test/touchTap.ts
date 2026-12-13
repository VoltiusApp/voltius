const touch = (el: Element, type: string, x: number) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const point = [{ clientX: x, clientY: 0 }];
  Object.defineProperties(event, { touches: { value: type === "touchend" ? [] : point }, changedTouches: { value: point } });
  el.dispatchEvent(event);
};

export function touchTap(el: Element, moveX = 0) {
  touch(el, "touchstart", 0);
  touch(el, "touchend", moveX);
}
