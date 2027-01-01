import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SplitHandle, type SplitHandleProps } from './SplitHandle';

interface NodeFsLike {
  readFileSync(path: string | URL, encoding: 'utf8'): string;
}

interface NodePathLike {
  resolve(...segments: string[]): string;
}

interface NodeProcessLike {
  cwd(): string;
  getBuiltinModule(id: string): unknown;
}

function loadSplitHandleCss(): string {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const fs = proc?.getBuiltinModule('node:fs') as NodeFsLike | undefined;
  const path = proc?.getBuiltinModule('node:path') as NodePathLike | undefined;
  if (!proc || !fs || !path) {
    throw new Error('Expected Node.js runtime with process.getBuiltinModule("node:fs")');
  }
  return fs.readFileSync(path.resolve(proc.cwd(), 'src/components/chrome/SplitHandle.css'), 'utf8');
}

function renderHandle(overrides: Partial<SplitHandleProps> = {}) {
  const onChange = vi.fn();
  const onReset = vi.fn();
  const onDragStart = vi.fn();
  const onDragEnd = vi.fn();

  const props: SplitHandleProps = {
    orientation: 'vertical',
    deltaSign: 1,
    value: 244,
    min: 180,
    max: 340,
    label: 'Resize layer rail (double-click to reset)',
    testId: 'rail-split-handle',
    onChange,
    onReset,
    onDragStart,
    onDragEnd,
    ...overrides,
  };

  const view = render(<SplitHandle {...props} />);
  const handle = screen.getByRole('separator', { name: props.label });
  return { ...view, handle, props, onChange, onReset, onDragStart, onDragEnd };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SplitHandle — ARIA semantics & rendering', () => {
  it('renders WAI-ARIA separator attributes, rounded bounds, testId, className, and 3-dot grip', () => {
    const { handle } = renderHandle({
      orientation: 'vertical',
      value: 244.6,
      min: 180.2,
      max: 339.7,
      className: 'custom-rail-splitter',
    });

    expect(handle.getAttribute('role')).toBe('separator');
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle.getAttribute('aria-label')).toBe('Resize layer rail (double-click to reset)');
    expect(handle.getAttribute('aria-valuenow')).toBe('245');
    expect(handle.getAttribute('aria-valuemin')).toBe('180');
    expect(handle.getAttribute('aria-valuemax')).toBe('340');
    expect(handle.tabIndex).toBe(0);
    expect(handle.getAttribute('aria-disabled')).toBeNull();
    expect(handle.getAttribute('data-dragging')).toBeNull();
    expect(handle.getAttribute('data-testid')).toBe('rail-split-handle');
    expect(handle.className).toContain('wf4-split-handle');
    expect(handle.className).toContain('wf4-split-handle--vertical');
    expect(handle.className).toContain('custom-rail-splitter');

    const dots = handle.querySelectorAll('.wf4-split-handle__dot');
    expect(dots).toHaveLength(3);
  });

  it('renders horizontal orientation attributes cleanly', () => {
    const { handle } = renderHandle({
      orientation: 'horizontal',
      deltaSign: -1,
      value: 320,
      min: 220,
      max: 540,
      label: 'Resize bottom inspector',
      testId: 'bottom-dock-handle',
    });

    expect(handle.getAttribute('aria-orientation')).toBe('horizontal');
    expect(handle.className).toContain('wf4-split-handle--horizontal');
    expect(handle.getAttribute('aria-valuenow')).toBe('320');
    expect(handle.getAttribute('aria-valuemin')).toBe('220');
    expect(handle.getAttribute('aria-valuemax')).toBe('540');
  });
});

describe('SplitHandle — keyboard resizing, reset & shortcut isolation', () => {
  it.each<{
    readonly caseName: string;
    readonly orientation: 'vertical' | 'horizontal';
    readonly deltaSign: 1 | -1;
    readonly value: number;
    readonly min: number;
    readonly max: number;
    readonly key: string;
    readonly shiftKey?: boolean;
    readonly step?: number;
    readonly shiftStep?: number;
    readonly expected: number;
  }>([
    {
      caseName: 'vertical +1 ArrowRight steps +16',
      orientation: 'vertical',
      deltaSign: 1,
      value: 244,
      min: 180,
      max: 340,
      key: 'ArrowRight',
      expected: 260,
    },
    {
      caseName: 'vertical +1 ArrowLeft steps -16',
      orientation: 'vertical',
      deltaSign: 1,
      value: 244,
      min: 180,
      max: 340,
      key: 'ArrowLeft',
      expected: 228,
    },
    {
      caseName: 'vertical +1 Shift+ArrowRight steps +48',
      orientation: 'vertical',
      deltaSign: 1,
      value: 244,
      min: 180,
      max: 340,
      key: 'ArrowRight',
      shiftKey: true,
      expected: 292,
    },
    {
      caseName: 'vertical +1 Shift+ArrowLeft steps -48',
      orientation: 'vertical',
      deltaSign: 1,
      value: 244,
      min: 180,
      max: 340,
      key: 'ArrowLeft',
      shiftKey: true,
      expected: 196,
    },
    {
      caseName: 'vertical -1 (Side dock) ArrowLeft widens by +16',
      orientation: 'vertical',
      deltaSign: -1,
      value: 392,
      min: 320,
      max: 800,
      key: 'ArrowLeft',
      expected: 408,
    },
    {
      caseName: 'vertical -1 (Side dock) ArrowRight narrows by -16',
      orientation: 'vertical',
      deltaSign: -1,
      value: 392,
      min: 320,
      max: 800,
      key: 'ArrowRight',
      expected: 376,
    },
    {
      caseName: 'vertical -1 (Side dock) Shift+ArrowLeft widens by +48',
      orientation: 'vertical',
      deltaSign: -1,
      value: 392,
      min: 320,
      max: 800,
      key: 'ArrowLeft',
      shiftKey: true,
      expected: 440,
    },
    {
      caseName: 'horizontal -1 (Bottom dock) ArrowUp grows by +16',
      orientation: 'horizontal',
      deltaSign: -1,
      value: 320,
      min: 220,
      max: 540,
      key: 'ArrowUp',
      expected: 336,
    },
    {
      caseName: 'horizontal -1 (Bottom dock) ArrowDown shrinks by -16',
      orientation: 'horizontal',
      deltaSign: -1,
      value: 320,
      min: 220,
      max: 540,
      key: 'ArrowDown',
      expected: 304,
    },
    {
      caseName: 'horizontal -1 (Bottom dock) Shift+ArrowUp grows by +48',
      orientation: 'horizontal',
      deltaSign: -1,
      value: 320,
      min: 220,
      max: 540,
      key: 'ArrowUp',
      shiftKey: true,
      expected: 368,
    },
    {
      caseName: 'horizontal +1 ArrowDown grows by +16',
      orientation: 'horizontal',
      deltaSign: 1,
      value: 300,
      min: 200,
      max: 500,
      key: 'ArrowDown',
      expected: 316,
    },
    {
      caseName: 'clamps at max bound on step overflow',
      orientation: 'vertical',
      deltaSign: 1,
      value: 335,
      min: 180,
      max: 340,
      key: 'ArrowRight',
      expected: 340,
    },
    {
      caseName: 'clamps at min bound on Shift+Arrow underflow',
      orientation: 'vertical',
      deltaSign: 1,
      value: 190,
      min: 180,
      max: 340,
      key: 'ArrowLeft',
      shiftKey: true,
      expected: 180,
    },
    {
      caseName: 'honors custom step and shiftStep overrides',
      orientation: 'vertical',
      deltaSign: 1,
      value: 240,
      min: 180,
      max: 340,
      key: 'ArrowRight',
      shiftKey: true,
      step: 10,
      shiftStep: 30,
      expected: 270,
    },
  ])('$caseName', ({ orientation, deltaSign, value, min, max, key, shiftKey, step, shiftStep, expected }) => {
    const { handle, onChange } = renderHandle({
      orientation,
      deltaSign,
      value,
      min,
      max,
      step,
      shiftStep,
    });
    handle.focus();

    const event = new KeyboardEvent('keydown', { key, shiftKey: Boolean(shiftKey), bubbles: true, cancelable: true });
    handle.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(expected);
  });

  it('calls onReset immediately on Home key and pointer double-click', () => {
    const { handle, onReset, onChange } = renderHandle();
    handle.focus();

    const homeEvent = new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true });
    handle.dispatchEvent(homeEvent);
    expect(homeEvent.defaultPrevented).toBe(true);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.doubleClick(handle);
    expect(onReset).toHaveBeenCalledTimes(2);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('isolates ArrowLeft, ArrowRight, ArrowUp, ArrowDown, and Home from window bubble-phase listeners on both orientations', () => {
    const windowKeyDownSpy = vi.fn();
    window.addEventListener('keydown', windowKeyDownSpy);

    try {
      // Vertical handle: isolates all 5 keys, only vertical arrows emit onChange
      const vertical = renderHandle({ orientation: 'vertical', deltaSign: 1, value: 244 });
      vertical.handle.focus();

      for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home']) {
        const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        vertical.handle.dispatchEvent(ev);
        expect(ev.defaultPrevented, `vertical ${key} should be defaultPrevented`).toBe(true);
      }

      // ArrowUp / ArrowDown should not emit onChange on a vertical handle
      expect(vertical.onChange).toHaveBeenCalledTimes(2);
      expect(vertical.onReset).toHaveBeenCalledTimes(1);
      expect(windowKeyDownSpy).not.toHaveBeenCalled();

      // Unrelated keys bubble normally and are not prevented
      const escEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      vertical.handle.dispatchEvent(escEv);
      expect(escEv.defaultPrevented).toBe(false);
      expect(windowKeyDownSpy).toHaveBeenCalledTimes(1);

      cleanup();
      windowKeyDownSpy.mockClear();

      // Horizontal handle: isolates ArrowLeft/ArrowRight too so DaylightScrubber never triggers
      const horizontal = renderHandle({ orientation: 'horizontal', deltaSign: -1, value: 320, min: 220, max: 540 });
      horizontal.handle.focus();

      for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home']) {
        const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        horizontal.handle.dispatchEvent(ev);
        expect(ev.defaultPrevented, `horizontal ${key} should be defaultPrevented`).toBe(true);
      }

      expect(horizontal.onChange).toHaveBeenCalledTimes(2);
      expect(horizontal.onReset).toHaveBeenCalledTimes(1);
      expect(windowKeyDownSpy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', windowKeyDownSpy);
    }
  });

  it('ignores modified shortcut chords (Ctrl/Alt/Meta + Arrow) without blocking browser shortcuts', () => {
    const { handle, onChange, onReset } = renderHandle();
    handle.focus();

    for (const mod of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
      const ev = new KeyboardEvent('keydown', { key: 'ArrowLeft', ...mod, bubbles: true, cancelable: true });
      handle.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    }

    expect(onChange).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();
  });
});

describe('SplitHandle — pointer drag lifecycle & idempotent cleanup', () => {
  it('captures pointer, sets data-dragging, emits clamped deltas with deltaSign, and ends once on pointerup', () => {
    const { handle, onChange, onDragStart, onDragEnd } = renderHandle({
      orientation: 'vertical',
      deltaSign: 1,
      value: 244,
      min: 180,
      max: 340,
    });

    const setPointerCapture = vi.fn();
    const releasePointerCapture = vi.fn();
    handle.setPointerCapture = setPointerCapture;
    handle.releasePointerCapture = releasePointerCapture;

    // Non-primary button is ignored
    fireEvent.pointerDown(handle, { button: 2, pointerId: 9, clientX: 244 });
    expect(onDragStart).not.toHaveBeenCalled();
    expect(handle.getAttribute('data-dragging')).toBeNull();
    expect(setPointerCapture).not.toHaveBeenCalled();

    // Primary button starts drag
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 244 });
    expect(setPointerCapture).toHaveBeenCalledWith(1);
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(handle.getAttribute('data-dragging')).toBe('true');

    // Second pointerdown during active drag does not double-fire onDragStart
    fireEvent.pointerDown(handle, { button: 0, pointerId: 2, clientX: 244 });
    expect(onDragStart).toHaveBeenCalledTimes(1);

    // Move right +30 -> 274
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 274 });
    expect(onChange).toHaveBeenLastCalledWith(274);

    // Move from another pointerId is ignored
    fireEvent.pointerMove(handle, { pointerId: 2, clientX: 100 });
    expect(onChange).toHaveBeenCalledTimes(1);

    // Move past max -> clamped to 340
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 500 });
    expect(onChange).toHaveBeenLastCalledWith(340);

    // Move below min -> clamped to 180
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 50 });
    expect(onChange).toHaveBeenLastCalledWith(180);

    // Release via pointerup
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 50 });
    expect(onDragEnd).toHaveBeenCalledTimes(1);
    expect(handle.getAttribute('data-dragging')).toBeNull();
    expect(releasePointerCapture).toHaveBeenCalledWith(1);

    // Subsequent moves after release do nothing
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 260 });
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('applies deltaSign=-1 correctly for right Side dock (vertical) and Bottom dock (horizontal)', () => {
    const side = renderHandle({
      orientation: 'vertical',
      deltaSign: -1,
      value: 392,
      min: 320,
      max: 700,
    });

    fireEvent.pointerDown(side.handle, { button: 0, pointerId: 3, clientX: 888 });
    // Dragging left (clientX decreases by 60) widens right dock by +60 -> 452
    fireEvent.pointerMove(side.handle, { pointerId: 3, clientX: 828 });
    expect(side.onChange).toHaveBeenLastCalledWith(452);
    // Dragging far right clamps at min 320
    fireEvent.pointerMove(side.handle, { pointerId: 3, clientX: 1200 });
    expect(side.onChange).toHaveBeenLastCalledWith(320);
    fireEvent.pointerUp(side.handle, { pointerId: 3 });
    expect(side.onDragEnd).toHaveBeenCalledTimes(1);

    cleanup();

    const bottom = renderHandle({
      orientation: 'horizontal',
      deltaSign: -1,
      value: 320,
      min: 220,
      max: 540,
      label: 'Resize bottom inspector',
    });

    fireEvent.pointerDown(bottom.handle, { button: 0, pointerId: 4, clientY: 480 });
    // Dragging upward (clientY decreases by 50) grows bottom dock height by +50 -> 370
    fireEvent.pointerMove(bottom.handle, { pointerId: 4, clientY: 430 });
    expect(bottom.onChange).toHaveBeenLastCalledWith(370);
    // Dragging far up clamps at max 540
    fireEvent.pointerMove(bottom.handle, { pointerId: 4, clientY: 100 });
    expect(bottom.onChange).toHaveBeenLastCalledWith(540);
    fireEvent.pointerUp(bottom.handle, { pointerId: 4 });
    expect(bottom.onDragEnd).toHaveBeenCalledTimes(1);
  });

  it.each<{
    readonly termination: string;
    readonly end: (handle: HTMLElement) => void;
  }>([
    {
      termination: 'pointerup',
      end: (handle) => {
        fireEvent.pointerUp(handle, { pointerId: 5 });
      },
    },
    {
      termination: 'pointercancel',
      end: (handle) => {
        fireEvent.pointerCancel(handle, { pointerId: 5 });
      },
    },
    {
      termination: 'lostpointercapture (bubbling)',
      end: (handle) => {
        fireEvent.lostPointerCapture(handle, { pointerId: 5 });
      },
    },
    {
      termination: 'lostpointercapture (non-bubbling native Event)',
      end: (handle) => {
        fireEvent(handle, new Event('lostpointercapture'));
      },
    },
    {
      termination: 'window blur',
      end: () => {
        fireEvent.blur(window);
      },
    },
  ])('cleans up drag state and calls onDragEnd once on $termination', ({ end }) => {
    const { handle, onDragStart, onDragEnd, onChange } = renderHandle();

    fireEvent.pointerDown(handle, { button: 0, pointerId: 5, clientX: 244 });
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(handle.getAttribute('data-dragging')).toBe('true');

    end(handle);

    expect(onDragEnd).toHaveBeenCalledTimes(1);
    expect(handle.getAttribute('data-dragging')).toBeNull();

    // Follow-up termination signals remain idempotent (never double-fire onDragEnd)
    fireEvent.pointerUp(handle, { pointerId: 5 });
    fireEvent.pointerCancel(handle, { pointerId: 5 });
    fireEvent.lostPointerCapture(handle, { pointerId: 5 });
    fireEvent.blur(window);
    expect(onDragEnd).toHaveBeenCalledTimes(1);

    // Drag moves after termination are ignored
    fireEvent.pointerMove(handle, { pointerId: 5, clientX: 300 });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('calls onDragEnd once and detaches window listeners on unmount mid-drag', () => {
    const { handle, unmount, onDragStart, onDragEnd } = renderHandle();

    fireEvent.pointerDown(handle, { button: 0, pointerId: 6, clientX: 244 });
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(handle.getAttribute('data-dragging')).toBe('true');

    unmount();
    expect(onDragEnd).toHaveBeenCalledTimes(1);

    // Window blur after unmount must not trigger onDragEnd again
    fireEvent.blur(window);
    expect(onDragEnd).toHaveBeenCalledTimes(1);
  });

  it('terminates an active drag cleanly when disabled becomes true mid-drag', () => {
    const { handle, rerender, props, onDragEnd, onChange } = renderHandle();

    fireEvent.pointerDown(handle, { button: 0, pointerId: 7, clientX: 244 });
    expect(handle.getAttribute('data-dragging')).toBe('true');

    rerender(<SplitHandle {...props} disabled />);
    expect(onDragEnd).toHaveBeenCalledTimes(1);
    expect(handle.getAttribute('data-dragging')).toBeNull();
    expect(handle.tabIndex).toBe(-1);
    expect(handle.getAttribute('aria-disabled')).toBe('true');

    fireEvent.pointerMove(handle, { pointerId: 7, clientX: 300 });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('survives throwing setPointerCapture / releasePointerCapture gracefully', () => {
    const { handle, onDragStart, onDragEnd, onChange } = renderHandle();
    handle.setPointerCapture = vi.fn(() => {
      throw new DOMException('Invalid pointerId', 'NotFoundError');
    });
    handle.releasePointerCapture = vi.fn(() => {
      throw new DOMException('Invalid pointerId', 'NotFoundError');
    });

    fireEvent.pointerDown(handle, { button: 0, pointerId: 8, clientX: 244 });
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(handle.getAttribute('data-dragging')).toBe('true');

    fireEvent.pointerMove(handle, { pointerId: 8, clientX: 264 });
    expect(onChange).toHaveBeenLastCalledWith(264);

    fireEvent.pointerUp(handle, { pointerId: 8 });
    expect(onDragEnd).toHaveBeenCalledTimes(1);
    expect(handle.getAttribute('data-dragging')).toBeNull();
  });

  it('prevents default text selection and blocks pointer propagation into parent map pan handlers', () => {
    const parentPointerDown = vi.fn();
    const parentPointerMove = vi.fn();
    const onChange = vi.fn();
    const onReset = vi.fn();

    render(
      <div onPointerDown={parentPointerDown} onPointerMove={parentPointerMove}>
        <SplitHandle
          orientation="vertical"
          deltaSign={1}
          value={244}
          min={180}
          max={340}
          label="Resize layer rail"
          onChange={onChange}
          onReset={onReset}
        />
      </div>,
    );

    const handle = screen.getByRole('separator', { name: 'Resize layer rail' });
    const downNotCancelled = fireEvent.pointerDown(handle, { button: 0, pointerId: 11, clientX: 244 });
    expect(downNotCancelled).toBe(false); // defaultPrevented === true
    expect(parentPointerDown).not.toHaveBeenCalled();

    fireEvent.pointerMove(handle, { pointerId: 11, clientX: 270 });
    expect(parentPointerMove).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith(270);

    fireEvent.pointerUp(handle, { pointerId: 11, clientX: 270 });
  });

  it('tracks pointermove and pointerup dispatched on window when pointer leaves handle without capture', () => {
    const { handle, onChange, onDragStart, onDragEnd } = renderHandle({
      orientation: 'vertical',
      deltaSign: 1,
      value: 244,
      min: 180,
      max: 340,
    });

    fireEvent.pointerDown(handle, { button: 0, pointerId: 12, clientX: 244 });
    expect(onDragStart).toHaveBeenCalledTimes(1);

    fireEvent.pointerMove(window, { pointerId: 12, clientX: 294 });
    expect(onChange).toHaveBeenLastCalledWith(294);

    fireEvent.pointerUp(window, { pointerId: 12, clientX: 294 });
    expect(onDragEnd).toHaveBeenCalledTimes(1);
    expect(handle.getAttribute('data-dragging')).toBeNull();
  });

  it('clamps against updated min/max bounds if viewport resizes mid-drag', () => {
    const { handle, rerender, props, onChange } = renderHandle({
      orientation: 'vertical',
      deltaSign: 1,
      value: 244,
      min: 180,
      max: 340,
    });

    fireEvent.pointerDown(handle, { button: 0, pointerId: 13, clientX: 244 });
    // Shrink max mid-drag (e.g. browser window narrowed)
    rerender(<SplitHandle {...props} max={260} />);

    fireEvent.pointerMove(handle, { pointerId: 13, clientX: 330 });
    expect(onChange).toHaveBeenLastCalledWith(260);

    fireEvent.pointerUp(handle, { pointerId: 13 });
  });

  it('handles exact min===max degenerate bounds and invalid step inputs safely', () => {
    const { handle, onChange } = renderHandle({
      orientation: 'vertical',
      deltaSign: 1,
      value: 200,
      min: 200,
      max: 200,
      step: -5,
      shiftStep: Number.NaN,
    });
    handle.focus();

    const ev = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    handle.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith(200);
  });
});

describe('SplitHandle — disabled (RBAC inertness)', () => {
  it('sets tabIndex=-1, aria-disabled="true", and ignores pointer, double-click, and keyboard inputs', () => {
    const { handle, onChange, onReset, onDragStart, onDragEnd } = renderHandle({ disabled: true });

    const setPointerCapture = vi.fn();
    handle.setPointerCapture = setPointerCapture;

    expect(handle.tabIndex).toBe(-1);
    expect(handle.getAttribute('aria-disabled')).toBe('true');
    expect(handle.getAttribute('data-disabled')).toBe('true');

    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 244 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 280 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 280 });
    fireEvent.doubleClick(handle);

    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home']) {
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      handle.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    }

    expect(setPointerCapture).not.toHaveBeenCalled();
    expect(onDragStart).not.toHaveBeenCalled();
    expect(onDragEnd).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();
    expect(handle.getAttribute('data-dragging')).toBeNull();
  });
});

describe('SplitHandle.css — geometry, tokens & responsive contract', () => {
  const css = loadSplitHandleCss();

  it('consumes --wf4-splitter-* custom properties with safe fallbacks', () => {
    expect(css).toContain('--wf4-splitter-line');
    expect(css).toContain('--wf4-splitter-grip');
    expect(css).toContain('--wf4-splitter-active');
    expect(css).toContain('--wf4-splitter-focus-ring');
    expect(css).toMatch(/var\(--wf4-splitter-line,\s*var\(--border-default,\s*var\(--border,/);
    expect(css).toMatch(/var\(--wf4-splitter-grip,\s*var\(--fg-muted,\s*var\(--text-muted,/);
    expect(css).toMatch(/var\(--wf4-splitter-active,\s*var\(--accent-primary,\s*var\(--accent,/);
  });

  it('maintains 12px hit strip with 0px layout-flow footprint, 0.45 resting grip opacity, 4px active bar, and <=720px hide', () => {
    expect(css).toMatch(/\.wf4-split-handle--vertical\s*\{[^}]*width:\s*12px;[^}]*margin-left:\s*-6px;[^}]*margin-right:\s*-6px;/s);
    expect(css).toMatch(/\.wf4-split-handle--horizontal\s*\{[^}]*height:\s*12px;[^}]*margin-top:\s*-6px;[^}]*margin-bottom:\s*-6px;/s);
    expect(css).toMatch(/\.wf4-split-handle__grip\s*\{[^}]*opacity:\s*0\.45;/s);
    expect(css).toMatch(/\.wf4-split-handle--vertical\s+\.wf4-split-handle__bar\s*\{[^}]*width:\s*4px;/s);
    expect(css).toMatch(/\.wf4-split-handle--horizontal\s+\.wf4-split-handle__bar\s*\{[^}]*height:\s*4px;/s);
    expect(css).toMatch(/@media\s*\(max-width:\s*720px\)\s*\{[^}]*\.wf4-split-handle\s*\{[^}]*display:\s*none;/s);
  });
});
