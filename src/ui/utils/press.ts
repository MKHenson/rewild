/**
 * Handlers that run `action` as the mouse goes down, or on Enter or Space on a
 * button. A click is lost when the press itself replaces the element, such as
 * when it blurs a field that saves and re-renders. Any such field is blurred
 * before `action` runs. The innermost pressed element takes the press.
 */
export function press(action: () => void) {
  return {
    onmousedown: (e: MouseEvent) => {
      if (e.button !== 0 || e.defaultPrevented) return;
      e.preventDefault();
      blurActiveElement();
      action();
    },
    onclick: (e: MouseEvent) => {
      if (e.detail !== 0 || e.defaultPrevented) return;
      e.preventDefault();
      action();
    },
  };
}

function blurActiveElement() {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement)
    active = active.shadowRoot.activeElement;
  (active as HTMLElement | null)?.blur();
}
