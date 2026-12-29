/**
 * The Cornerways mark: a bold corner in the brand colour with the home, a dot
 * in currentColor, tucked inside it. The app icons use the same idea: the
 * corner top-left, the app's picture where the dot is.
 */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
      <path d="M5 20.5V10.5A5.5 5.5 0 0 1 10.5 5H20.5" stroke="var(--cw-brand, #1d5b43)" strokeWidth="4" strokeLinecap="round" />
      <circle cx="15.5" cy="15.5" r="3.4" fill="currentColor" />
    </svg>
  );
}
