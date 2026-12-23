import { Period } from '../types'

export interface ShortcutItem {
  keys: string[]
  description: string
}

export interface ShortcutGroup {
  title: string
  items: ShortcutItem[]
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: '빠른 전환 · 검색',
    items: [
      { keys: ['?'], description: '단축키 안내 모달 열기 / 닫기' },
      { keys: ['A–Z'], description: '바로 타이핑해 종목 검색 열기' },
      { keys: ['Ctrl / ⌘', 'K'], description: '종목 검색 모달 열기' },
      { keys: ['1–9'], description: '빠른 시간봉 입력 (예: 15, 240, 1d + Enter)' },
      { keys: ['/'], description: '지표 추가/관리 모달 열기' },
      { keys: ['Esc'], description: '현재 모달 · 메뉴 · 선택 도형 닫기/취소' }
    ]
  },
  {
    title: '차트 이동 · 줌 · 스케일',
    items: [
      { keys: ['← / →'], description: '차트 좌우 스크롤 (Shift 함께 누르면 빠른 이동)' },
      { keys: ['+ / -'], description: '차트 확대 / 축소' },
      { keys: ['가격축 드래그'], description: '캔들 세로 확대(위로) / 축소(아래로)' },
      { keys: ['가격축 더블클릭'], description: '가격 자동 맞춤 (터치는 두 번 탭)' },
      { keys: ['Alt', 'R'], description: '차트 뷰 초기화 (최신 봉 + Y축 자동 맞춤)' },
      { keys: ['Home'], description: '차트 뷰 초기화 (최신 봉 복귀)' },
      { keys: ['Alt', 'Shift', 'L'], description: '로그(Log) 스케일 토글' },
      { keys: ['Alt', 'Shift', 'P'], description: '백분율(%) 스케일 토글' },
      { keys: ['Alt', 'Shift', 'G'], description: '배경 격자선 표시 토글' },
      { keys: ['Alt', 'B'], description: '좌측 작도 도구바 보이기 / 숨기기' }
    ]
  },
  {
    title: '작도 도구 · 편집',
    items: [
      { keys: ['Alt', 'H'], description: '수평선 그리기' },
      { keys: ['Alt', 'J'], description: '수평 반직선 그리기' },
      { keys: ['Alt', 'V'], description: '수직선 그리기' },
      { keys: ['Alt', 'T'], description: '추세선 그리기' },
      { keys: ['Alt', 'P'], description: '평행 채널 그리기' },
      { keys: ['Alt', 'F'], description: '피보나치 되돌림 그리기' },
      { keys: ['Alt', 'L'], description: '롱 포지션 (R:R) 배치' },
      { keys: ['Alt', 'S'], description: '숏 포지션 (R:R) 배치' },
      { keys: ['Alt', 'D'], description: '가격 / 기간 측정 자' },
      { keys: ['Alt', 'M'], description: '텍스트 메모 추가' },
      { keys: ['Alt', 'G'], description: '자석 모드 순환 (끄기 → 약한 → 강한)' },
      { keys: ['Alt', 'K'], description: '선택된 도형 잠금 / 해제' },
      { keys: ['Alt', 'Shift', 'H'], description: '모든 작도 도형 일시 숨기기 / 표시' },
      { keys: ['Ctrl / ⌘', 'D'], description: '선택된 도형 복제' },
      { keys: ['Ctrl / ⌘', 'Z'], description: '작도 실행 취소 (Undo)' },
      { keys: ['Ctrl / ⌘', 'Y'], description: '작도 다시 실행 (Redo, 또는 Cmd+Shift+Z)' },
      { keys: ['Del'], description: '선택된 도형 삭제' }
    ]
  },
  {
    title: '알림 · 리플레이 · 캡처',
    items: [
      { keys: ['Alt', 'A'], description: '현재가 기준 빠른 가격 알림 추가' },
      { keys: ['Alt', 'E'], description: '바 리플레이 시작 / 종료 (또는 Alt+Shift+R)' },
      { keys: ['Space'], description: '리플레이 재생 / 일시정지 (리플레이 중)' },
      { keys: ['[ / ]'], description: '리플레이 이전 봉 / 다음 봉 한 칸씩 이동' },
      { keys: ['Alt', 'I'], description: '차트 스냅샷 캡처 (또는 Cmd+Shift+S)' },
      { keys: ['Alt', 'U'], description: '작도 포함 차트 링크·이미지 공유 모달 열기' }
    ]
  },
  {
    title: '멀티차트 레이아웃 (터미널)',
    items: [
      { keys: ['Alt', '1'], description: '단일 차트(1분할) 전환' },
      { keys: ['Alt', '2'], description: '좌우 2분할 차트 전환' },
      { keys: ['Alt', '3'], description: '상하 2분할 차트 전환' },
      { keys: ['Alt', '4'], description: '4분할 차트 전환' },
      { keys: ['Alt', '5 / 6 / 8'], description: '3분할 / 6분할 / 8분할 전환' },
      { keys: ['Alt', 'Enter'], description: '활성 패널 최대화 / 복원' },
      { keys: ['Tab'], description: '다음 활성 차트 패널로 포커스 전환' },
      { keys: ['Alt', 'W'], description: '우측 관심종목 사이드바 열기 / 닫기' },
      { keys: ['[ / ]'], description: '관심종목 이전 / 다음 (바 리플레이 중에는 이전 / 다음 봉)' },
      { keys: ['Esc'], description: '연속 복기 종료' }
    ]
  }
]

/**
 * macOS Option(Alt) 특수문자나 한글 두벌식 IME 상태에서도
 * 물리 키(KeyboardEvent.code)를 일관된 소문자 키 토큰으로 정규화합니다.
 */
export function getNormalizedKey (code?: string, key?: string): string {
  if (code) {
    if (/^Key[A-Z]$/.test(code)) {
      return code.slice(3).toLowerCase()
    }
    if (/^Digit[0-9]$/.test(code)) {
      return code.slice(5)
    }
    if (/^Numpad[0-9]$/.test(code)) {
      return code.slice(6)
    }
    switch (code) {
      case 'Slash': return '/'
      case 'BracketLeft': return '['
      case 'BracketRight': return ']'
      case 'Equal':
      case 'NumpadAdd':
        return '='
      case 'Minus':
      case 'NumpadSubtract':
        return '-'
      case 'Space': return ' '
    }
  }
  return (key ?? '').toLowerCase()
}

function matchOrCreatePeriod (
  multiplier: number,
  timespan: Period['timespan'],
  text: string,
  availablePeriods: Period[]
): Period {
  const matched = availablePeriods.find(p => p.multiplier === multiplier && p.timespan === timespan)
  return matched ?? { multiplier, timespan, text }
}

function formatUnitLabel (multiplier: number, timespan: Period['timespan']): string {
  switch (timespan) {
    case 'minute': return `${multiplier}분봉`
    case 'hour': return `${multiplier}시간봉`
    case 'day': return `${multiplier}일봉`
    case 'week': return `${multiplier}주봉`
    case 'month': return `${multiplier}개월봉`
    case 'year': return `${multiplier}년봉`
    default: return `${multiplier}${timespan}`
  }
}

/**
 * 빠른 입력용 시간봉 문자열(예: '15', '60', '240', '4h', '1d', '1w', '1M')을 Period로 파싱합니다.
 */
export function parseQuickPeriodInput (
  raw: string,
  availablePeriods: Period[] = []
): { period: Period, label: string } | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  // 1) 순수 숫자 입력 (분 단위 기준)
  if (/^\d+$/.test(trimmed)) {
    const mins = parseInt(trimmed, 10)
    if (!Number.isFinite(mins) || mins <= 0) return null
    if (mins % 1440 === 0) {
      const days = mins / 1440
      const period = matchOrCreatePeriod(days, 'day', `${days}D`, availablePeriods)
      return { period, label: `${period.text} (${formatUnitLabel(period.multiplier, period.timespan)})` }
    }
    if (mins >= 60 && mins % 60 === 0) {
      const hours = mins / 60
      const period = matchOrCreatePeriod(hours, 'hour', `${hours}H`, availablePeriods)
      return { period, label: `${period.text} (${formatUnitLabel(period.multiplier, period.timespan)})` }
    }
    const period = matchOrCreatePeriod(mins, 'minute', `${mins}m`, availablePeriods)
    return { period, label: `${period.text} (${formatUnitLabel(period.multiplier, period.timespan)})` }
  }

  // 2) 단일 문자 축약 (d/w/m/M)
  if (/^[dDwWmMyY]$/.test(trimmed)) {
    if (trimmed === 'M') {
      const period = matchOrCreatePeriod(1, 'month', '1M', availablePeriods)
      return { period, label: `${period.text} (${formatUnitLabel(1, 'month')})` }
    }
    if (trimmed === 'm') {
      const period = matchOrCreatePeriod(1, 'minute', '1m', availablePeriods)
      return { period, label: `${period.text} (${formatUnitLabel(1, 'minute')})` }
    }
    const lower = trimmed.toLowerCase()
    if (lower === 'd') {
      const period = matchOrCreatePeriod(1, 'day', '1D', availablePeriods)
      return { period, label: `${period.text} (${formatUnitLabel(1, 'day')})` }
    }
    if (lower === 'w') {
      const period = matchOrCreatePeriod(1, 'week', '1W', availablePeriods)
      return { period, label: `${period.text} (${formatUnitLabel(1, 'week')})` }
    }
    if (lower === 'y') {
      const period = matchOrCreatePeriod(1, 'year', '1Y', availablePeriods)
      return { period, label: `${period.text} (${formatUnitLabel(1, 'year')})` }
    }
  }

  // 3) 숫자 + 단위 접미사 (예: 15m, 4h, 1d, 1w, 1M, 1mo)
  const match = /^(\d+)\s*(mo|M|m|h|H|d|D|w|W|y|Y)$/.exec(trimmed)
  if (!match) return null
  const num = parseInt(match[1], 10)
  const unit = match[2]
  if (!Number.isFinite(num) || num <= 0) return null

  let timespan: Period['timespan']
  let suffix: string
  if (unit === 'M' || unit === 'mo') {
    timespan = 'month'
    suffix = 'M'
  } else if (unit === 'm') {
    timespan = 'minute'
    suffix = 'm'
  } else if (unit === 'h' || unit === 'H') {
    timespan = 'hour'
    suffix = 'H'
  } else if (unit === 'd' || unit === 'D') {
    timespan = 'day'
    suffix = 'D'
  } else if (unit === 'w' || unit === 'W') {
    timespan = 'week'
    suffix = 'W'
  } else {
    timespan = 'year'
    suffix = 'Y'
  }

  const period = matchOrCreatePeriod(num, timespan, `${num}${suffix}`, availablePeriods)
  return { period, label: `${period.text} (${formatUnitLabel(period.multiplier, period.timespan)})` }
}

export type BracketAction = 'bar-prev' | 'bar-next' | 'prev' | 'next' | null

/** `[` `]` 우선순위: 입력창·IME → 모달 → 바 리플레이 → 연속 복기·관심종목 순회 */
export function resolveBracketAction (
  normKey: string,
  ctx: { typing?: boolean, modalOpen?: boolean, replayActive?: boolean }
): BracketAction {
  if ((normKey !== '[' && normKey !== ']') || ctx.typing || ctx.modalOpen) return null
  if (ctx.replayActive) return normKey === '[' ? 'bar-prev' : 'bar-next'
  return normKey === '[' ? 'prev' : 'next'
}
