import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import './SplitHandle.css';

export type SplitHandleOrientation = 'vertical' | 'horizontal';
export type SplitHandleDeltaSign = 1 | -1;

export interface SplitHandleProps {
  readonly orientation: SplitHandleOrientation;
  readonly deltaSign: SplitHandleDeltaSign;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly shiftStep?: number;
  readonly label: string;
  readonly disabled?: boolean;
  readonly testId?: string;
  readonly className?: string;
  readonly onChange: (nextValue: number) => void;
  readonly onReset: () => void;
  readonly onDragStart?: () => void;
  readonly onDragEnd?: () => void;
}

const DEFAULT_STEP_PX = 16;
const DEFAULT_SHIFT_STEP_PX = 48;

const ISOLATED_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home']);

interface DragSession {
  readonly pointerId: number | undefined;
  readonly startCoord: number;
  readonly startValue: number;
  readonly orientation: SplitHandleOrientation;
  readonly deltaSign: SplitHandleDeltaSign;
}

function clampSplitValue(next: number, min: number, max: number): number {
  const low = Math.min(min, max);
  const high = Math.max(min, max);
  if (!Number.isFinite(next)) return low;
  return Math.min(high, Math.max(low, next));
}

function sanitizeStep(candidate: number | undefined, fallback: number): number {
  if (candidate !== undefined && Number.isFinite(candidate) && candidate > 0) {
    return candidate;
  }
  return fallback;
}

function pointerMatchesSession(
  eventPointerId: number | undefined,
  sessionPointerId: number | undefined,
): boolean {
  if (typeof eventPointerId === 'number' && typeof sessionPointerId === 'number') {
    return eventPointerId === sessionPointerId;
  }
  return true;
}

export function SplitHandle({
  orientation,
  deltaSign,
  value,
  min,
  max,
  step = DEFAULT_STEP_PX,
  shiftStep = DEFAULT_SHIFT_STEP_PX,
  label,
  disabled = false,
  testId,
  className,
  onChange,
  onReset,
  onDragStart,
  onDragEnd,
}: SplitHandleProps) {
  const handleRef = useRef<HTMLDivElement | null>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const detachListenersRef = useRef<(() => void) | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const latestRef = useRef({
    min,
    max,
    onChange,
    onReset,
    onDragStart,
    onDragEnd,
  });
  latestRef.current = {
    min,
    max,
    onChange,
    onReset,
    onDragStart,
    onDragEnd,
  };

  const applyDragMove = useCallback((pointerId: number | undefined, clientX: number, clientY: number) => {
    const session = dragSessionRef.current;
    if (!session) return;
    if (!pointerMatchesSession(pointerId, session.pointerId)) return;

    const currentCoord = session.orientation === 'vertical' ? clientX : clientY;
    const rawDelta = currentCoord - session.startCoord;
    const { min: currentMin, max: currentMax, onChange: emitChange } = latestRef.current;
    const nextValue = clampSplitValue(
      Math.round(session.startValue + rawDelta * session.deltaSign),
      currentMin,
      currentMax,
    );
    emitChange(nextValue);
  }, []);

  const finishDrag = useCallback(
    (options?: { readonly pointerId?: number; readonly unmounting?: boolean }) => {
      const session = dragSessionRef.current;
      if (!session) return;
      if (!pointerMatchesSession(options?.pointerId, session.pointerId)) return;

      // Clear active session first so re-entrant lostpointercapture or unmount
      // callbacks cannot fire onDragEnd a second time.
      dragSessionRef.current = null;

      const detach = detachListenersRef.current;
      detachListenersRef.current = null;
      detach?.();

      const el = handleRef.current;
      if (el && typeof session.pointerId === 'number' && typeof el.releasePointerCapture === 'function') {
        try {
          el.releasePointerCapture(session.pointerId);
        } catch {
          // Pointer capture may already have been released by the browser or synthetic test event.
        }
      }

      if (!options?.unmounting) {
        setIsDragging(false);
      }

      latestRef.current.onDragEnd?.();
    },
    [],
  );

  // Terminate any active drag cleanly if the handle becomes disabled (e.g. RBAC overlay).
  useEffect(() => {
    if (disabled) {
      finishDrag({ unmounting: false });
    }
  }, [disabled, finishDrag]);

  // Guarantee idempotent cleanup if unmounted mid-drag.
  useEffect(() => {
    return () => {
      finishDrag({ unmounting: true });
    };
  }, [finishDrag]);

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (disabled) return;
      if (e.button !== 0) return;
      if (dragSessionRef.current !== null) return;

      e.preventDefault();
      e.stopPropagation();

      const el = e.currentTarget;
      const pointerId = typeof e.pointerId === 'number' ? e.pointerId : undefined;
      if (typeof el.setPointerCapture === 'function' && pointerId !== undefined) {
        try {
          el.setPointerCapture(pointerId);
        } catch {
          // Synthetic test events or unsupported pointerIds may throw NotFoundError.
        }
      }

      dragSessionRef.current = {
        pointerId,
        startCoord: orientation === 'vertical' ? e.clientX : e.clientY,
        startValue: value,
        orientation,
        deltaSign,
      };

      const onWindowPointerMove = (nativeEvent: PointerEvent) => {
        applyDragMove(nativeEvent.pointerId, nativeEvent.clientX, nativeEvent.clientY);
      };
      const onWindowPointerEnd = (nativeEvent: PointerEvent) => {
        finishDrag({ pointerId: nativeEvent.pointerId, unmounting: false });
      };
      const onWindowBlur = () => {
        finishDrag({ unmounting: false });
      };
      const onNativeLostPointerCapture = (nativeEvent: Event) => {
        const pid =
          'pointerId' in nativeEvent && typeof (nativeEvent as PointerEvent).pointerId === 'number'
            ? (nativeEvent as PointerEvent).pointerId
            : undefined;
        finishDrag({ pointerId: pid, unmounting: false });
      };

      window.addEventListener('pointermove', onWindowPointerMove);
      window.addEventListener('pointerup', onWindowPointerEnd);
      window.addEventListener('pointercancel', onWindowPointerEnd);
      window.addEventListener('blur', onWindowBlur);
      el.addEventListener('lostpointercapture', onNativeLostPointerCapture);

      detachListenersRef.current = () => {
        window.removeEventListener('pointermove', onWindowPointerMove);
        window.removeEventListener('pointerup', onWindowPointerEnd);
        window.removeEventListener('pointercancel', onWindowPointerEnd);
        window.removeEventListener('blur', onWindowBlur);
        el.removeEventListener('lostpointercapture', onNativeLostPointerCapture);
      };

      setIsDragging(true);
      latestRef.current.onDragStart?.();
    },
    [applyDragMove, deltaSign, disabled, finishDrag, orientation, value],
  );

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragSessionRef.current) return;
      e.stopPropagation();
      applyDragMove(e.pointerId, e.clientX, e.clientY);
    },
    [applyDragMove],
  );

  const handlePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragSessionRef.current) return;
      e.stopPropagation();
      finishDrag({ pointerId: e.pointerId, unmounting: false });
    },
    [finishDrag],
  );

  const handlePointerCancel = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragSessionRef.current) return;
      e.stopPropagation();
      finishDrag({ pointerId: e.pointerId, unmounting: false });
    },
    [finishDrag],
  );

  const handleLostPointerCapture = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragSessionRef.current) return;
      e.stopPropagation();
      finishDrag({ pointerId: e.pointerId, unmounting: false });
    },
    [finishDrag],
  );

  const handleDoubleClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (disabled) return;
      e.preventDefault();
      e.stopPropagation();
      latestRef.current.onReset();
    },
    [disabled],
  );

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (disabled) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (!ISOLATED_KEYS.has(e.key)) return;

      // Always preventDefault + stopPropagation on all directional arrows & Home
      // so App.tsx / DaylightScrubber global bubble-phase shortcuts never trigger.
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Home') {
        latestRef.current.onReset();
        return;
      }

      let direction: 1 | -1 | 0 = 0;
      if (orientation === 'vertical') {
        if (e.key === 'ArrowRight') direction = 1;
        else if (e.key === 'ArrowLeft') direction = -1;
      } else {
        if (e.key === 'ArrowDown') direction = 1;
        else if (e.key === 'ArrowUp') direction = -1;
      }

      if (direction === 0) return;

      const baseStep = sanitizeStep(step, DEFAULT_STEP_PX);
      const largeStep = sanitizeStep(shiftStep, DEFAULT_SHIFT_STEP_PX);
      const delta = direction * (e.shiftKey ? largeStep : baseStep) * deltaSign;
      const nextValue = clampSplitValue(Math.round(value + delta), min, max);
      latestRef.current.onChange(nextValue);
    },
    [deltaSign, disabled, max, min, orientation, shiftStep, step, value],
  );

  const classes = [
    'wf4-split-handle',
    `wf4-split-handle--${orientation}`,
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={handleRef}
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      aria-disabled={disabled ? 'true' : undefined}
      tabIndex={disabled ? -1 : 0}
      title={disabled ? undefined : label}
      data-testid={testId}
      data-orientation={orientation}
      data-dragging={isDragging ? 'true' : undefined}
      data-disabled={disabled ? 'true' : undefined}
      className={classes}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handleLostPointerCapture}
      onKeyDown={handleKeyDown}
      onDoubleClick={handleDoubleClick}
    >
      <span className="wf4-split-handle__line" aria-hidden="true" />
      <span className="wf4-split-handle__bar" aria-hidden="true" />
      <span className="wf4-split-handle__grip" aria-hidden="true">
        <span className="wf4-split-handle__dot" />
        <span className="wf4-split-handle__dot" />
        <span className="wf4-split-handle__dot" />
      </span>
    </div>
  );
}
