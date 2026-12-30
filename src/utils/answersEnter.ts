/** A focused button or link, Cancel included, answers Enter itself. */
export const answersEnter = (el: Element | null): boolean => !!el?.matches("button,a[href],summary");

/** In a sign-in prompt, Enter still connects after a click on the eye or on an option already picked. */
export const answersEnterInPrompt = (el: Element | null): boolean =>
  answersEnter(el) && !el?.matches('[tabindex="-1"],[aria-pressed="true"]');
