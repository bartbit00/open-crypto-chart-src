/**
 * 사용자가 자기 봇을 연결하는 텔레그램 채널. 브라우저가 Bot API를 직접 부른다.
 * 토큰·Chat ID는 이 키에만 두며 백업·복원·공유 링크에 넣지 않는다.
 */
export const TELEGRAM_KEY = 'oc:telegram-byok:v1'
export const TELEGRAM_MAX_TEXT = 4000

export interface TelegramConfig {
  enabled: boolean
  botToken: string
  chatId: string
}

export interface TelegramResult {
  ok: boolean
  error?: string
}

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const EMPTY: TelegramConfig = { enabled: false, botToken: '', chatId: '' }

/** 토큰은 요청 경로에 들어가므로 정해진 글자만 허용한다 */
export const isValidBotToken = (token: string): boolean => /^\d{3,}:[A-Za-z0-9_-]{20,}$/.test(token)
export const isValidChatId = (chatId: string): boolean => /^(-?\d+|@[A-Za-z0-9_]{4,})$/.test(chatId)

const defaultStorage = (): KeyValueStorage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function loadTelegramConfig (storage: KeyValueStorage | null = defaultStorage()): TelegramConfig {
  try {
    const parsed = JSON.parse(storage?.getItem(TELEGRAM_KEY) ?? 'null')
    if (typeof parsed?.botToken !== 'string' || typeof parsed.chatId !== 'string') return EMPTY
    return { enabled: parsed.enabled === true, botToken: parsed.botToken, chatId: parsed.chatId }
  } catch {
    return EMPTY
  }
}

export function saveTelegramConfig (config: TelegramConfig, storage: KeyValueStorage | null = defaultStorage()): boolean {
  if (!storage) return false
  try {
    storage.setItem(TELEGRAM_KEY, JSON.stringify({
      enabled: config.enabled,
      botToken: config.botToken.trim(),
      chatId: config.chatId.trim()
    }))
    return true
  } catch {
    return false
  }
}

export function clearTelegramConfig (storage: KeyValueStorage | null = defaultStorage()): void {
  try {
    storage?.removeItem(TELEGRAM_KEY)
  } catch {
    // 저장소 접근 불가
  }
}

export async function sendTelegramMessage (
  config: Pick<TelegramConfig, 'botToken' | 'chatId'>,
  text: string,
  fetchImpl: typeof fetch = fetch
): Promise<TelegramResult> {
  const botToken = config.botToken.trim()
  const chatId = config.chatId.trim()
  if (!isValidBotToken(botToken)) return { ok: false, error: '봇 토큰 형식이 올바르지 않습니다' }
  if (!isValidChatId(chatId)) return { ok: false, error: 'Chat ID 형식이 올바르지 않습니다' }
  try {
    // 폼 본문은 CORS 사전 요청 없이 전송된다
    const res = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      body: new URLSearchParams({ chat_id: chatId, text: text.slice(0, TELEGRAM_MAX_TEXT) }),
      referrerPolicy: 'no-referrer'
    })
    if (res.ok) return { ok: true }
    const body = await res.json().catch(() => null)
    return { ok: false, error: typeof body?.description === 'string' ? body.description : `HTTP ${res.status}` }
  } catch {
    // 오류 메시지에는 토큰이 든 주소가 섞일 수 있어 그대로 내보내지 않는다
    return { ok: false, error: '텔레그램에 연결하지 못했습니다' }
  }
}

/** 한 번에 발동한 알람은 메시지 하나로 묶는다. 꺼져 있으면 아무것도 보내지 않는다 */
export async function sendTelegramAlerts (
  messages: string[],
  storage: KeyValueStorage | null = defaultStorage(),
  fetchImpl?: typeof fetch
): Promise<TelegramResult | null> {
  const config = loadTelegramConfig(storage)
  if (!config.enabled || messages.length === 0) return null
  return sendTelegramMessage(config, messages.join('\n'), fetchImpl)
}
