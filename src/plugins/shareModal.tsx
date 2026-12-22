import { Component, Show, createSignal, onCleanup, onMount } from 'solid-js'
import { SharedChartPayload } from './shareChartHelpers'

export interface ShareChartModalProps {
  symbolLabel: string
  periodText: string
  drawingCount: number
  shareUrl: string
  pngDataUrl: string
  onCopied?: (msg: string) => void
  onClose: () => void
}

const ShareChartModal: Component<ShareChartModalProps> = props => {
  const [copiedState, setCopiedState] = createSignal<string>('')
  const canWebShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  onMount(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        props.onClose()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    onCleanup(() => window.removeEventListener('keydown', handleKey, true))
  })

  const notifyCopied = (key: string, msg: string) => {
    setCopiedState(key)
    props.onCopied?.(msg)
    setTimeout(() => setCopiedState(''), 2500)
  }

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(props.shareUrl)
      notifyCopied('url', '작도 포함 차트 공유 링크를 복사했습니다')
    } catch {
      notifyCopied('url', '주소창에서 복사하거나 다시 시도해 주세요')
    }
  }

  const handleCopyKakaoText = async () => {
    const text = `[OPEN CRYPTO] ${props.symbolLabel} (${props.periodText}) 차트 분석 공유 (작도 ${props.drawingCount}개)\n${props.shareUrl}`
    try {
      await navigator.clipboard.writeText(text)
      notifyCopied('kakao', '카톡 전송용 문구+링크를 복사했습니다')
    } catch {
      notifyCopied('kakao', '클립보드 복사 권한을 확인해 주세요')
    }
  }

  const handleNativeShare = async () => {
    try {
      await navigator.share({
        title: `OPEN CRYPTO — ${props.symbolLabel} (${props.periodText})`,
        text: `${props.symbolLabel} (${props.periodText}) 차트 분석 (작도 ${props.drawingCount}개)`,
        url: props.shareUrl
      })
    } catch {
      // ignore user cancel
    }
  }

  const handleCopyImage = async () => {
    try {
      const res = await fetch(props.pngDataUrl)
      const blob = await res.blob()
      const ClipboardItemCtor = (window as any).ClipboardItem
      if (ClipboardItemCtor && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': blob })])
        notifyCopied('img', '차트 이미지를 복사했습니다 (카톡/텔레그램 Ctrl+V 붙여넣기 가능)')
        return
      }
    } catch {
      // fall through to download notice
    }
    handleDownloadPng()
    notifyCopied('img', '브라우저 정책으로 이미지 파일로 저장했습니다')
  }

  const handleDownloadPng = () => {
    const a = document.createElement('a')
    a.download = `chart-${props.symbolLabel.replace(/[^a-zA-Z0-9_-]/g, '_')}-${props.periodText}.png`
    a.href = props.pngDataUrl
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  return (
    <div class="klinecharts-pro-modal klinecharts-pro-share-backdrop" onClick={props.onClose}>
      <div class="klinecharts-pro-share-modal" onClick={e => e.stopPropagation()}>
        <div class="share-modal-header">
          <div class="title-wrap">
            <span class="title">🔗 차트 & 작도 공유</span>
            <span class="badge">{props.symbolLabel} · {props.periodText} · 작도 {props.drawingCount}개</span>
          </div>
          <button type="button" class="close-btn" aria-label="닫기" onClick={props.onClose} title="닫기 (Esc)">×</button>
        </div>

        <Show when={props.pngDataUrl}>
          <div class="share-preview-box">
            <img src={props.pngDataUrl} alt="차트 공유 미리보기" />
          </div>
        </Show>

        <div class="share-section">
          <div class="section-label">1. 작도가 살아있는 인터랙티브 공유 링크 (다른 친구가 열면 선·메모 그대로 복원)</div>
          <div class="share-url-row">
            <input
              name="shareChartUrl"
              aria-label="차트 공유 링크"
              type="text"
              readonly
              value={props.shareUrl}
              onClick={e => e.currentTarget.select()}
            />
            <button type="button" class="primary" onClick={handleCopyUrl}>
              {copiedState() === 'url' ? '✓ 복사됨' : '🔗 링크 복사'}
            </button>
          </div>
          <div class="share-btn-row">
            <button type="button" class="secondary" onClick={handleCopyKakaoText}>
              {copiedState() === 'kakao' ? '✓ 문구+링크 복사됨' : '💬 카톡 문구+링크 복사'}
            </button>
            <Show when={canWebShare}>
              <button type="button" class="secondary" onClick={handleNativeShare}>
                📲 기기 공유창 열기
              </button>
            </Show>
          </div>
        </div>

        <div class="share-section">
          <div class="section-label">2. 이미지로 바로 보내기 (채팅창 Ctrl+V / Cmd+V 붙여넣기)</div>
          <div class="share-btn-row">
            <button type="button" class="secondary" onClick={handleCopyImage}>
              {copiedState() === 'img' ? '✓ 이미지 복사됨' : '📋 차트 이미지 복사'}
            </button>
            <button type="button" class="secondary" onClick={handleDownloadPng}>
              💾 PNG 이미지 저장
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

export interface ShareReceiveModalProps {
  payload: SharedChartPayload
  existingCount: number
  onPreview: () => void
  onMerge: () => void
  onReplace: () => void
  onCancel: () => void
}

/** 받은 링크의 문자열은 모두 JSX 바인딩(텍스트 노드)으로만 표시한다 */
export const ShareReceiveModal: Component<ShareReceiveModalProps> = props => {
  onMount(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        props.onCancel()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    onCleanup(() => window.removeEventListener('keydown', handleKey, true))
  })

  const indicators = () => [...props.payload.mainIndicators, ...props.payload.subIndicators]
  const symbolLabel = () => props.payload.symbol.shortName ?? props.payload.symbol.ticker

  return (
    <div class="klinecharts-pro-modal klinecharts-pro-share-backdrop">
      <div class="klinecharts-pro-share-modal" role="dialog" aria-label="공유받은 차트 열기">
        <div class="share-modal-header">
          <div class="title-wrap">
            <span class="title">공유받은 차트</span>
          </div>
          <button type="button" class="close-btn" aria-label="닫기" onClick={props.onCancel} title="취소 (Esc)">×</button>
        </div>

        <dl class="share-summary">
          <dt>종목</dt>
          <dd>{symbolLabel()} <span class="muted">{props.payload.symbol.exchange ?? 'BINANCE_PERP'}</span></dd>
          <dt>시간봉</dt>
          <dd>{props.payload.period.text}</dd>
          <dt>작도</dt>
          <dd>{props.payload.drawings.length}개</dd>
          <dt>지표</dt>
          <dd>{indicators().length}개 <span class="muted">{indicators().join(', ')}</span></dd>
        </dl>
        <div class="share-note">
          이 종목에 저장된 내 작도는 {props.existingCount}개입니다. 선택하기 전까지는 아무것도 바뀌지 않습니다.
        </div>

        <div class="share-section">
          <div class="share-btn-row">
            <button type="button" class="secondary" onClick={props.onPreview}>미리보기</button>
            <button type="button" class="primary" onClick={props.onMerge}>내 작도와 병합</button>
            <button type="button" class="secondary" onClick={props.onReplace}>교체 (기존 작도 백업)</button>
            <button type="button" class="secondary" onClick={props.onCancel}>취소</button>
          </div>
        </div>
      </div>
    </div>
  )
}

export default ShareChartModal
