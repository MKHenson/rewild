/**
 * True when the key was typed into one of the page's own controls, such as an
 * editor field beside the game, rather than into `canvas` or the page itself.
 */
export function isPageControlKey(
  event: KeyboardEvent,
  canvas: HTMLElement | null
): boolean {
  const target = event.composedPath()[0] ?? event.target;
  return (
    target instanceof Element &&
    target !== canvas &&
    target !== document.body &&
    target !== document.documentElement
  );
}

/** Takes focus off the page's control that has it, inside shadow roots too. */
export function blurPageControl(): void {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement)
    active = active.shadowRoot.activeElement;
  if (active instanceof HTMLElement && active !== document.body) active.blur();
}
