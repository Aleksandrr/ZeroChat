/**
 * AvatarField unit tests (feature: avatar system).
 *
 * Covers:
 *   1. Render: fallback + hidden file input + visible «Изменить фото» label;
 *      remove button hidden when no avatar is set.
 *   2. Remove: with a value present, the X button fires onChange(null).
 *   3. Errors: a failed resize surfaces the dictionary message (role=alert).
 *   4. Success: a processed file surfaces onChange(dataUri).
 *
 * NOTE: @testing-library/react is unavailable in this sandbox (its peer
 * dep @testing-library/dom is not installed), so the render tests use
 * `react-dom/client` directly with a manual `act()` + microtask flush —
 * same approach as MobileFolderTabs.test.tsx.
 */
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// --- Mocks (before component import) --------------------------------------

const mockFileToAvatarDataUri = vi.fn<(file: File) => Promise<{ dataUri: string }>>();
vi.mock('@/lib/avatar/resize', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    fileToAvatarDataUri: (file: File) => mockFileToAvatarDataUri(file),
  };
});

import { t } from '@/i18n';
import { AvatarResizeError } from '@/lib/avatar/resize';

import { AvatarField } from '../AvatarField';

// --- Radix Avatar helper: jsdom never "loads" images ----------------------

/**
 * Radix AvatarImage renders its <img> only after a successful image load
 * (it probes with `new window.Image()` and checks complete/naturalWidth).
 * jsdom has no resource loading, so we stub an Image that "loads"
 * synchronously whenever a truthy src is assigned.
 */
class AutoLoadingImage {
  complete = false;
  naturalWidth = 0;
  naturalHeight = 0;
  crossOrigin: string | null = null;
  referrerPolicy = '';
  #listeners = new Map<string, ((event: { currentTarget: AutoLoadingImage }) => void)[]>();
  #src = '';
  set src(value: string) {
    this.#src = value;
    if (value) {
      this.complete = true;
      this.naturalWidth = 1;
      this.naturalHeight = 1;
      queueMicrotask(() => {
        for (const fn of this.#listeners.get('load') ?? []) {
          fn({ currentTarget: this });
        }
      });
    }
  }
  get src() {
    return this.#src;
  }
  addEventListener(type: string, fn: (event: { currentTarget: AutoLoadingImage }) => void) {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: (event: { currentTarget: AutoLoadingImage }) => void) {
    this.#listeners.set(type, (this.#listeners.get(type) ?? []).filter((f) => f !== fn));
  }
}

// --- Harness ----------------------------------------------------------------

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function render(props: React.ComponentProps<typeof AvatarField>): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  // Double flush: mount + effects (Radix AvatarImage mounts its <img>
  // from an effect — a single synchronous act is not enough in jsdom).
  await act(async () => {
    root!.render(<AvatarField {...props} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  mockFileToAvatarDataUri.mockReset();
  vi.stubGlobal('Image', AutoLoadingImage as unknown as typeof Image);
});

afterEach(() => {
  vi.unstubAllGlobals();
  act(() => {
    root?.unmount();
  });
  container?.remove();
  container = null;
  root = null;
});

// --- Tests --------------------------------------------------------------------

describe('AvatarField', () => {
  it('renders the fallback, the change label and a hidden file input; no remove without a value', async () => {
    await render({
      value: null,
      fallback: <span data-testid="fallback">AB</span>,
      alt: 'test',
      onChange: vi.fn(),
    });

    expect(container!.querySelector('[data-testid="fallback"]')).not.toBeNull();
    const input = container!.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.className).toContain('sr-only');
    expect(input.getAttribute('accept')).toBe('image/png,image/jpeg,image/webp,image/gif');

    // Label with dictionary text (asserted via t() — no raw cyrillic here).
    const label = container!.querySelector('label');
    expect(label?.textContent).toContain(t('avatar.change'));

    // No remove button without a value.
    expect(container!.querySelector(`button[aria-label="${t('avatar.remove')}"]`)).toBeNull();
  });

  it('shows the avatar image and the remove button when a value is set; remove fires onChange(null)', async () => {
    const onChange = vi.fn();
    await render({
      value: 'data:image/png;base64,AAAA',
      fallback: <span>AB</span>,
      alt: 'test alt',
      onChange,
    });

    const img = container!.querySelector('img[alt="test alt"]');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('data:image/png;base64,AAAA');

    const remove = container!.querySelector(`button[aria-label="${t('avatar.remove')}"]`) as HTMLButtonElement;
    expect(remove).not.toBeNull();
    act(() => {
      remove.click();
    });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('surfaces a dictionary error when processing fails', async () => {
    mockFileToAvatarDataUri.mockRejectedValueOnce(new AvatarResizeError('unsupported-type'));
    const onChange = vi.fn();
    await render({ value: null, fallback: <span>AB</span>, alt: 't', onChange });

    const input = container!.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array(4)], 'a.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    const alert = container!.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(t('errors.avatar.unsupportedType'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('fires onChange(dataUri) after a successful processing round-trip', async () => {
    mockFileToAvatarDataUri.mockResolvedValueOnce({ dataUri: 'data:image/webp;base64,OK' });
    const onChange = vi.fn();
    await render({ value: null, fallback: <span>AB</span>, alt: 't', onChange });

    const input = container!.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array(4)], 'a.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    expect(onChange).toHaveBeenCalledWith('data:image/webp;base64,OK');
    // Error line stays hidden.
    expect(container!.querySelector('[role="alert"]')).toBeNull();
  });
});
