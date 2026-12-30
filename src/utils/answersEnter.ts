/** A focused button or link, Cancel included, answers Enter itself. */
export const answersEnter = (el: Element | null): boolean => !!el?.matches("button,a[href],summary");
