// Pawl's mark: a small robot whose antenna is a pawl, a lever on a pivot that lets a wheel turn one way only.
export function Logo() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M 12 7.6 L 15.7 3.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="16.4" cy="2.9" r="1.6" fill="currentColor" />
      <rect x="1" y="11.6" width="2.8" height="5" rx="1.4" fill="currentColor" />
      <rect x="20.2" y="11.6" width="2.8" height="5" rx="1.4" fill="currentColor" />
      <rect x="2.8" y="7" width="18.4" height="14.6" rx="5" fill="currentColor" />
      <rect x="5.4" y="9.7" width="13.2" height="8.6" rx="3.6" fill="var(--bg)" />
      <circle cx="9.5" cy="13.4" r="1.55" fill="currentColor" />
      <circle cx="14.5" cy="13.4" r="1.55" fill="currentColor" />
      <path d="M 10.3 16 Q 12 17.3 13.7 16" stroke="currentColor" strokeWidth="1.2" fill="none" strokeLinecap="round" />
    </svg>
  );
}
