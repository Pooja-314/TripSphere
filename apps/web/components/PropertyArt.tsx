/** Deterministic illustrated cover (no stock photos): horizon, sun and water tinted per property. */
export function PropertyArt({ seed, className = '' }: { seed: string; className?: string }) {
  const h = [...seed].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const hue = h % 360;
  const sunX = 25 + (h % 50);
  return (
    <svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`sky${h}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={`hsl(${hue} 55% 82%)`} />
          <stop offset="1" stopColor={`hsl(${(hue + 30) % 360} 70% 92%)`} />
        </linearGradient>
      </defs>
      <rect width="400" height="240" fill={`url(#sky${h})`} />
      <circle cx={sunX * 4} cy="95" r="34" fill={`hsl(${(hue + 40) % 360} 90% 70%)`} opacity="0.9" />
      <path
        d={`M0 150 Q 80 ${110 + (h % 30)} 160 140 T 320 ${130 + (h % 20)} T 400 140 V240 H0Z`}
        fill={`hsl(${(hue + 160) % 360} 30% 40%)`}
        opacity="0.75"
      />
      <path d="M0 175 Q 100 160 200 178 T 400 170 V240 H0Z" fill={`hsl(${(hue + 190) % 360} 45% 32%)`} />
      <path
        d="M0 200 Q 120 190 240 205 T 400 198 V240 H0Z"
        fill={`hsl(${(hue + 200) % 360} 50% 22%)`}
        opacity="0.9"
      />
    </svg>
  );
}
