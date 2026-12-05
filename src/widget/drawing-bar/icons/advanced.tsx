export const measureRulerIcon = (className?: string) => (
  <svg class={className} viewBox="0 0 22 22">
    <path d="M3 15L15 3l4 4L7 19 3 15z" fill="none" stroke="currentColor" stroke-width="1.5" />
    <line x1="7.5" y1="10.5" x2="9.5" y2="12.5" stroke="currentColor" stroke-width="1.4" />
    <line x1="10.5" y1="7.5" x2="12.5" y2="9.5" stroke="currentColor" stroke-width="1.4" />
    <line x1="13.5" y1="4.5" x2="15" y2="6" stroke="currentColor" stroke-width="1.4" />
  </svg>
)

export const textNoteIcon = (className?: string) => (
  <svg class={className} viewBox="0 0 22 22">
    <path d="M5 5h12M11 5v12M8 17h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" fill="none" />
  </svg>
)

export const scenarioPathIcon = (className?: string) => (
  <svg class={className} viewBox="0 0 22 22">
    <polyline points="3,16 8,8 13,13 18,5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    <polygon points="19,4 14.5,5.2 17.8,8.5" fill="currentColor" />
  </svg>
)

export const fixedRangeVpIcon = (className?: string) => (
  <svg class={className} viewBox="0 0 22 22">
    <rect x="4" y="4" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 2" />
    <rect x="4" y="6" width="6" height="2.2" fill="currentColor" />
    <rect x="4" y="10" width="11" height="2.2" fill="currentColor" />
    <rect x="4" y="14" width="8" height="2.2" fill="currentColor" />
  </svg>
)
