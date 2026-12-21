// Match the filled playback icons from PreviewButton without importing the API player.
const shapes = {
  play: <path fill="currentColor" stroke="none" d="M7 4.5v15a1 1 0 0 0 1.5.86l13-7.5a1 1 0 0 0 0-1.72l-13-7.5A1 1 0 0 0 7 4.5z" />,
  pause: <g fill="currentColor" stroke="none"><rect x="5" y="4" width="5" height="16" rx="1" /><rect x="14" y="4" width="5" height="16" rx="1" /></g>,
  lock: <><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M7 10V7a5 5 0 0 1 10 0v3M12 14v3" /></>,
  wave: <path d="M2 10v4m4-8v12m4-15v18m4-13v8m4-11v14m4-9v4" />,
  tracks: <path d="M3 4v16M7 6h13v4H7zM7 14h9v4H7z" />,
  chain: <><rect x="2" y="7" width="7" height="10" rx="1.5" /><rect x="15" y="7" width="7" height="10" rx="1.5" /><path d="M9 12h6" /></>,
  trophy: <path d="M7 3h10v7a5 5 0 0 1-10 0zM7 5H2q0 7 5 7m10-7h5q0 7-5 7M12 15v5m-4 1h8" />,
  plus: <path d="M5 12h14M12 5v14" />,
  close: <path d="M6 6l12 12M6 18 18 6" />,
  upload: <path d="M12 15V3m-6 6 6-6 6 6M4 15v5h16v-5" />,
  download: <path d="M12 3v12m-6-6 6 6 6-6M4 15v5h16v-5" />,
  left: <path d="M3 12h17M10 5l-7 7 7 7" />,
  right: <path d="M21 12H4m10-7 7 7-7 7" />,
  check: <path d="M4 12l5 5L20 6" />,
  midi: <><circle cx="12" cy="12" r="9" /><path strokeWidth="2.5" d="M7 13v.1M8.2 9v.1M12 7v.1M15.8 9v.1M17 13v.1M12 19v2" /></>,
  mix: <path d="M3 8h4m4 0h10M3 16h10m4 0h4M7 5h4v6H7zm6 8h4v6h-4z" />,
};

export function Icon({ name }: { name: keyof typeof shapes }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {shapes[name]}
    </svg>
  );
}
