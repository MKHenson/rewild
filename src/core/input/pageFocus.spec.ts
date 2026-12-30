import { blurPageControl, isPageControlKey } from './pageFocus';

function keyFrom(target: EventTarget): KeyboardEvent {
  let seen: KeyboardEvent | null = null;
  const listener = (e: Event) => {
    seen = e as KeyboardEvent;
    result = isPageControlKey(seen, canvas);
  };
  document.addEventListener('keydown', listener);
  target.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, composed: true })
  );
  document.removeEventListener('keydown', listener);
  return seen!;
}

let canvas: HTMLCanvasElement;
let result: boolean;

beforeEach(() => {
  canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
});

afterEach(() => document.body.replaceChildren());

function shadowInput(): HTMLInputElement {
  const host = document.createElement('div');
  const input = document.createElement('input');
  host.attachShadow({ mode: 'open' }).appendChild(input);
  document.body.appendChild(host);
  return input;
}

describe('isPageControlKey', () => {
  it('is true for a field inside a shadow root', () => {
    keyFrom(shadowInput());
    expect(result).toBe(true);
  });

  it('is false for the canvas, the body and the document', () => {
    for (const target of [canvas, document.body, document]) {
      keyFrom(target);
      expect(result).toBe(false);
    }
  });
});

describe('blurPageControl', () => {
  it('blurs a field inside a shadow root', () => {
    const input = shadowInput();
    const root = input.getRootNode() as ShadowRoot;
    input.focus();
    expect(root.activeElement).toBe(input);

    blurPageControl();
    expect(root.activeElement).toBeNull();
  });
});
