import { useEffect, useState, useSyncExternalStore } from 'react';
import { previewState, stopPreview, subscribe, togglePreview, type PreviewSource } from '../preview';

const PlayIcon = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
    <path d="M7 4.5v15a1 1 0 0 0 1.5.86l13-7.5a1 1 0 0 0 0-1.72l-13-7.5A1 1 0 0 0 7 4.5z" />
  </svg>
);

const PauseIcon = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
    <rect x="5" y="4" width="5" height="16" rx="1" />
    <rect x="14" y="4" width="5" height="16" rx="1" />
  </svg>
);

interface Props {
  source: PreviewSource;
  /** Used in the button's accessible name. */
  name: string;
}

/** Play / pause for one model: a spinner while it loads, then a pause icon. */
export function PreviewButton({ source, name }: Props) {
  const state = useSyncExternalStore(subscribe, () => previewState(source.id));
  const [failed, setFailed] = useState(false);

  // Leaving the page stops the model it was playing.
  useEffect(() => () => {
    if (previewState(source.id) !== 'idle') stopPreview();
  }, [source.id]);

  const toggle = () => {
    setFailed(false);
    togglePreview(source).catch(() => setFailed(true));
  };

  return (
    <>
      {failed && <span className="model-row-error">Preview failed</span>}
      <button
        type="button"
        className="preview-btn"
        onClick={toggle}
        disabled={state === 'loading'}
        aria-label={state === 'playing' ? `Pause ${name}` : `Play ${name}`}
      >
        {state === 'loading' ? <span className="preview-spinner" /> : state === 'playing' ? <PauseIcon /> : <PlayIcon />}
      </button>
    </>
  );
}
