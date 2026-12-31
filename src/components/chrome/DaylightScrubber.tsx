import { useEffect, useRef, useState } from 'react';
import { DAYLIGHT_HOURS } from '../../domain/geo';
import { selectForecastDate, selectIsScrubberDisabled, useForecastStore } from '../../state';
import '../../styles/tokens.css';
import './chrome.css';

export interface DaylightScrubberProps {
  readonly playIntervalMs?: number;
  readonly enableKeyboardShortcuts?: boolean;
  readonly className?: string;
}

const MIN_HOUR = DAYLIGHT_HOURS[0];
const MAX_HOUR = DAYLIGHT_HOURS[DAYLIGHT_HOURS.length - 1];

const SCRUBBER_DISABLED_TOOLTIP =
  'Daily PFD is integrated across the day — switch to Predicted thermals, Thermal height, or XC speed, or open Skew-T / Split view in the Inspector to scrub hours.';

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export function DaylightScrubber({
  playIntervalMs = 650,
  enableKeyboardShortcuts = true,
  className,
}: DaylightScrubberProps) {
  const { state, actions } = useForecastStore();
  const [playing, setPlaying] = useState(false);

  const isDisabled = selectIsScrubberDisabled(state);
  const forecastDate = selectForecastDate(state);

  const hourRef = useRef(state.hour);
  hourRef.current = state.hour;

  // Halt animation immediately if scrubber transitions to disabled state.
  useEffect(() => {
    if (isDisabled && playing) {
      setPlaying(false);
    }
  }, [isDisabled, playing]);

  // Daylight animation timer loop (08:00..19:00 wrapping cleanly).
  useEffect(() => {
    if (!playing || isDisabled) return;

    const timerId = window.setInterval(() => {
      const current = hourRef.current;
      const next = current >= MAX_HOUR ? MIN_HOUR : current + 1;
      actions.setHour(next);
    }, playIntervalMs);

    return () => {
      window.clearInterval(timerId);
    };
  }, [playing, isDisabled, playIntervalMs, actions]);

  // Keyboard ArrowLeft / ArrowRight scrubbing when enabled.
  useEffect(() => {
    if (!enableKeyboardShortcuts || isDisabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (isEditableEventTarget(e.target)) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        actions.stepHour(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        actions.stepHour(1);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [enableKeyboardShortcuts, isDisabled, actions]);

  const paddedHour = String(state.hour).padStart(2, '0');
  const timeReadout = `${forecastDate ? `${forecastDate} · ` : ''}${paddedHour}:00 local${
    state.hour === 14 ? ' (peak lift)' : ''
  }`;

  const hintText = isDisabled
    ? 'Daily PFD · select Thermals, Height, or XC, or open Skew-T / Split to scrub hours'
    : state.layer === 'pfd'
      ? 'Scrubbing Skew-T sounding (08:00–19:00 local) · ←/→ arrows'
      : 'Hourly forecast & Skew-T (08:00–19:00 local) · ←/→ arrows';

  const canStepPrev = !isDisabled && state.hour > MIN_HOUR;
  const canStepNext = !isDisabled && state.hour < MAX_HOUR;

  return (
    <div
      className={`wn-scrubber-bar${className ? ` ${className}` : ''}`}
      role="region"
      aria-label="Daylight hour scrubber"
      data-disabled={isDisabled ? 'true' : 'false'}
      title={isDisabled ? SCRUBBER_DISABLED_TOOLTIP : undefined}
    >
      <div className="wn-scrubber-controls">
        <button
          type="button"
          className="wn-btn-secondary"
          disabled={isDisabled}
          aria-pressed={playing && !isDisabled}
          aria-label={playing && !isDisabled ? 'Pause daylight animation' : 'Play daylight animation'}
          title={isDisabled ? SCRUBBER_DISABLED_TOOLTIP : playing ? 'Pause animation' : 'Play daylight animation'}
          onClick={() => setPlaying((prev) => !prev)}
        >
          {playing && !isDisabled ? 'Pause' : 'Play'}
        </button>

        <button
          type="button"
          className="wn-btn-secondary wn-scrubber-step-btn"
          disabled={!canStepPrev}
          aria-label="Previous hour"
          title={isDisabled ? SCRUBBER_DISABLED_TOOLTIP : 'Previous hour (←)'}
          onClick={() => actions.stepHour(-1)}
        >
          ←
        </button>

        <button
          type="button"
          className="wn-btn-secondary wn-scrubber-step-btn"
          disabled={!canStepNext}
          aria-label="Next hour"
          title={isDisabled ? SCRUBBER_DISABLED_TOOLTIP : 'Next hour (→)'}
          onClick={() => actions.stepHour(1)}
        >
          →
        </button>
      </div>

      <div className="wn-scrubber-main">
        <div className="wn-scrubber-top">
          <span className="wn-scrubber-time" data-testid="scrubber-time">
            {timeReadout}
          </span>
          <span className="wn-scrubber-hint" data-testid="scrubber-hint">
            {hintText}
          </span>
        </div>

        <input
          type="range"
          className="wn-scrubber-slider"
          min={MIN_HOUR}
          max={MAX_HOUR}
          step={1}
          value={state.hour}
          disabled={isDisabled}
          aria-label="Local daylight hour"
          aria-valuetext={`${paddedHour}:00 local`}
          title={isDisabled ? SCRUBBER_DISABLED_TOOLTIP : `Local daylight hour (${paddedHour}:00)`}
          onChange={(e) => {
            const parsed = Number.parseInt(e.target.value, 10);
            if (Number.isInteger(parsed)) {
              actions.setHour(parsed);
            }
          }}
        />

        <div className="wn-hour-ticks" aria-hidden="true">
          {DAYLIGHT_HOURS.map((h) => (
            <span
              key={h}
              className={`wn-hour-tick${state.hour === h ? ' is-active' : ''}`}
            >
              {String(h).padStart(2, '0')}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
