// Company mark: a four-arm swirl of spiralling strands in the brand indigo,
// with rounded ends. Each arm is two strands (outer and inner) whose radius
// grows along their length, so the mark reads as moving air. Single colour,
// no background: works on paper and on graphite. Strands are generated and
// stored here; the other arms are the same two paths rotated by 90°.
const OUTER =
  'M79.00 50.00 L79.39 51.35 L79.72 52.73 L79.99 54.15 L80.19 55.59 L80.31 57.07 L80.37 58.56 L80.34 60.08 L80.25 61.61 L80.07 63.15 L79.82 64.71 L79.49 66.26 L79.08 67.82 L78.58 69.37 L78.00 70.91 L77.35 72.44 L76.60 73.95 L75.78 75.45 L74.88 76.91 L73.89 78.35 L72.83 79.75 L71.69 81.11 L70.46 82.43 L69.17 83.71 L67.80 84.93 L66.35 86.09 L64.84 87.20 L63.26 88.24 L61.62 89.22 L59.91 90.12 L58.15 90.95 L56.32 91.70 L54.45 92.37 L52.53 92.95 L50.57 93.45 L48.56 93.85 L46.52 94.16 L44.45 94.38 L42.35 94.50 L40.23 94.52 L38.09 94.43'
const INNER =
  'M64.83 55.99 L65.00 56.76 L65.12 57.54 L65.21 58.35 L65.26 59.17 L65.26 60.01 L65.22 60.86 L65.14 61.72 L65.01 62.60 L64.84 63.48 L64.62 64.37 L64.35 65.26 L64.04 66.15 L63.68 67.04 L63.26 67.93 L62.80 68.80 L62.29 69.67 L61.74 70.53 L61.13 71.38 L60.47 72.20 L59.77 73.01 L59.02 73.80 L58.22 74.56 L57.37 75.30 L56.48 76.00 L55.55 76.68 L54.57 77.32 L53.55 77.92 L52.49 78.49 L51.39 79.02 L50.26 79.50 L49.09 79.94 L47.88 80.33 L46.64 80.67 L45.37 80.96 L44.08 81.19 L42.76 81.37 L41.41 81.50 L40.05 81.57 L38.66 81.58 L37.26 81.52'
const ANGLES = [0, 90, 180, 270]

interface Props {
  size?: number
  /** Spin the swirl, e.g. while loading. */
  spinning?: boolean
  className?: string
}

export function Logo({ size = 96, spinning = false, className }: Props) {
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} className={className} role="img" aria-label="Logo">
      <g
        className={spinning ? 'logo-rotor spinning' : 'logo-rotor'}
        fill="none"
        style={{ stroke: 'var(--brand)' }}
        strokeWidth={6.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {ANGLES.map((a) => (
          <g key={a} transform={`rotate(${a} 50 50)`}>
            <path d={OUTER} />
            <path d={INNER} />
          </g>
        ))}
      </g>
    </svg>
  )
}
