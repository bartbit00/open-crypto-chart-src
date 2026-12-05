export const longPositionIcon = (className?: string) => (
  <svg class={className} viewBox="0 0 22 22">
    <rect x="3" y="3" width="16" height="8" rx="1" fill="rgba(8,153,129,0.28)" stroke="#089981" stroke-width="1.4" />
    <rect x="3" y="11" width="16" height="8" rx="1" fill="rgba(242,54,69,0.28)" stroke="#f23645" stroke-width="1.4" />
    <line x1="2" y1="11" x2="20" y2="11" stroke="currentColor" stroke-width="1.5" />
  </svg>
)

export const shortPositionIcon = (className?: string) => (
  <svg class={className} viewBox="0 0 22 22">
    <rect x="3" y="3" width="16" height="8" rx="1" fill="rgba(242,54,69,0.28)" stroke="#f23645" stroke-width="1.4" />
    <rect x="3" y="11" width="16" height="8" rx="1" fill="rgba(8,153,129,0.28)" stroke="#089981" stroke-width="1.4" />
    <line x1="2" y1="11" x2="20" y2="11" stroke="currentColor" stroke-width="1.5" />
  </svg>
)
