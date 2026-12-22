import { Component, Show, createSignal } from 'solid-js'
import {
  clearTelegramConfig,
  isValidBotToken,
  isValidChatId,
  loadTelegramConfig,
  saveTelegramConfig,
  sendTelegramMessage
} from '../../alerts/channels/telegram'

const TelegramSettings: Component = () => {
  const saved = loadTelegramConfig()
  const [enabled, setEnabled] = createSignal(saved.enabled)
  const [botToken, setBotToken] = createSignal(saved.botToken)
  const [chatId, setChatId] = createSignal(saved.chatId)
  const [status, setStatus] = createSignal<{ ok: boolean, text: string } | null>(null)
  const [sending, setSending] = createSignal(false)

  const config = () => ({ enabled: enabled(), botToken: botToken().trim(), chatId: chatId().trim() })

  const save = () => {
    const next = config()
    if (next.enabled && !(isValidBotToken(next.botToken) && isValidChatId(next.chatId))) {
      setStatus({ ok: false, text: '봇 토큰과 Chat ID 형식을 확인해 주세요' })
      return
    }
    setStatus(saveTelegramConfig(next)
      ? { ok: true, text: next.enabled ? '저장했습니다 · 알람이 울리면 전송합니다' : '저장했습니다 · 전송은 꺼져 있습니다' }
      : { ok: false, text: '저장하지 못했습니다' })
  }

  const test = async () => {
    setSending(true)
    const result = await sendTelegramMessage(config(), '코인 차트 알람 테스트 메시지입니다')
    setSending(false)
    setStatus(result.ok ? { ok: true, text: '테스트 메시지를 보냈습니다' } : { ok: false, text: result.error ?? '전송 실패' })
  }

  const remove = () => {
    clearTelegramConfig()
    setEnabled(false)
    setBotToken('')
    setChatId('')
    setStatus({ ok: true, text: '저장한 토큰을 지웠습니다' })
  }

  return (
    <details class="al-telegram">
      <summary>텔레그램 알림 (선택){saved.enabled ? ' · 켜짐' : ''}</summary>
      <form class="al-tg-body" onSubmit={e => { e.preventDefault(); save() }}>
        <div class="al-limit">
          토큰은 이 브라우저에만 암호화 없이 저장되며 백업·공유 링크에는 담기지 않습니다. 알림 전용 봇을 사용해 주세요.
        </div>
        <input
          name="telegramBotToken"
          type="password"
          autocomplete="off"
          spellcheck={false}
          aria-label="Telegram Bot Token"
          placeholder="Bot Token"
          value={botToken()}
          onInput={e => setBotToken(e.currentTarget.value)}
        />
        <input
          name="telegramChatId"
          autocomplete="off"
          spellcheck={false}
          aria-label="Telegram Chat ID"
          placeholder="Chat ID"
          value={chatId()}
          onInput={e => setChatId(e.currentTarget.value)}
        />
        <label>
          <input name="telegramEnabled" type="checkbox" checked={enabled()} onChange={e => setEnabled(e.currentTarget.checked)} />
          알람이 울리면 텔레그램으로 보내기
        </label>
        <div class="al-row">
          <button type="button" class="al-submit" onClick={save}>저장</button>
          <button type="button" disabled={sending()} onClick={test}>{sending() ? '보내는 중' : '테스트 발송'}</button>
          <button type="button" onClick={remove}>지우기</button>
        </div>
        <Show when={status()}>
          <div role="status" class={status()!.ok ? 'al-ok' : 'al-error'}>{status()!.text}</div>
        </Show>
      </form>
    </details>
  )
}

export default TelegramSettings
