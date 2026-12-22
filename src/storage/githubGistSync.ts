/**
 * 사용자의 GitHub Secret Gist에 백업 파일을 올리고 내려받는다. 브라우저가 GitHub API를 직접 부른다.
 * 토큰은 GITHUB_SYNC_KEY에만 두며 백업·Gist 본문에 넣지 않는다.
 */
import { loadTelegramConfig } from '../alerts/channels/telegram'
import { BACKUP_MAX_BYTES, BackupFile, GITHUB_SYNC_KEY, parseBackup } from './backup'

export { GITHUB_SYNC_KEY }
export const GIST_BACKUP_FILENAME = 'open-crypto-chart-backup.json'
export const GIST_ALERT_STATE_FILENAME = 'open-crypto-chart-alert-state.json'

const API = 'https://api.github.com'
const TIMEOUT_MS = 15_000

export interface GithubSyncConfig {
  /** `gist` 권한만 가진 Personal Access Token */
  token: string
  /** 비어 있으면 첫 Push 때 Secret Gist를 만든다 */
  gistId: string
  lastSyncedAt?: string
  lastRemoteUpdatedAt?: string
  /** 마지막으로 주고받은 백업 본문의 지문. 알람 러너가 상태 파일만 고친 것은 충돌로 보지 않는다 */
  lastContentHash?: string
}

export class GithubSyncError extends Error {
  constructor (message: string, readonly status?: number) {
    super(message)
    this.name = 'GithubSyncError'
  }
}

export class GistConflictError extends Error {
  constructor (readonly remoteUpdatedAt: string) {
    super('원격 백업이 이 기기의 마지막 동기화 이후에 바뀌었습니다')
    this.name = 'GistConflictError'
  }
}

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const defaultStorage = (): KeyValueStorage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const EMPTY: GithubSyncConfig = { token: '', gistId: '' }

export const isValidGithubToken = (token: string): boolean => /^[A-Za-z0-9_]{20,255}$/.test(token)
/** Gist ID는 요청 경로에 들어가므로 영문·숫자만 허용한다 */
export const isValidGistId = (gistId: string): boolean => /^[A-Za-z0-9]{1,64}$/.test(gistId)

export function loadGithubSyncConfig (storage: KeyValueStorage | null = defaultStorage()): GithubSyncConfig {
  try {
    const parsed = JSON.parse(storage?.getItem(GITHUB_SYNC_KEY) ?? 'null')
    if (typeof parsed?.token !== 'string' || typeof parsed.gistId !== 'string') return EMPTY
    const config: GithubSyncConfig = { token: parsed.token, gistId: parsed.gistId }
    for (const key of ['lastSyncedAt', 'lastRemoteUpdatedAt', 'lastContentHash'] as const) {
      if (typeof parsed[key] === 'string') config[key] = parsed[key]
    }
    return config
  } catch {
    return EMPTY
  }
}

export function saveGithubSyncConfig (config: GithubSyncConfig, storage: KeyValueStorage | null = defaultStorage()): boolean {
  if (!storage) return false
  try {
    storage.setItem(GITHUB_SYNC_KEY, JSON.stringify(config))
    return true
  } catch {
    return false
  }
}

export function clearGithubSyncConfig (storage: KeyValueStorage | null = defaultStorage()): void {
  try {
    storage?.removeItem(GITHUB_SYNC_KEY)
  } catch {
    // 저장소 접근 불가
  }
}

/** FNV-1a. 보안 용도가 아니라 본문이 바뀌었는지만 본다 */
function contentHash (text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return `${text.length}:${(hash >>> 0).toString(16)}`
}

const statusMessage = (status: number): string => {
  if (status === 401) return 'GitHub 토큰이 올바르지 않거나 만료되었습니다 (401)'
  if (status === 403) return '권한이 없거나 GitHub 호출 한도를 넘었습니다. 토큰의 gist 권한을 확인해 주세요 (403)'
  if (status === 404) return 'Gist를 찾을 수 없습니다. Gist ID와 토큰의 gist 권한을 확인해 주세요 (404)'
  return `GitHub 요청이 실패했습니다 (${status})`
}

interface RequestOptions {
  url: string
  fetchImpl: typeof fetch
  token?: string
  method?: string
  body?: unknown
  as?: 'json' | 'text'
}

async function request ({ url, fetchImpl, token, method = 'GET', body, as = 'json' }: RequestOptions): Promise<any> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await fetchImpl(url, {
      method,
      // raw_url에는 토큰을 보내지 않는다
      headers: token
        ? { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' }
        : undefined,
      body: body === undefined ? undefined : JSON.stringify(body),
      // GitHub 응답은 60초 캐시되어 충돌 확인이 옛 값을 볼 수 있다
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    })
    if (!res.ok) throw new GithubSyncError(statusMessage(res.status), res.status)
    return as === 'text' ? await res.text() : await res.json()
  } catch (e) {
    if (e instanceof GithubSyncError) throw e
    throw new GithubSyncError(controller.signal.aborted
      ? 'GitHub이 15초 안에 응답하지 않았습니다'
      : 'GitHub에 연결하지 못했습니다. 네트워크를 확인해 주세요')
  } finally {
    clearTimeout(timer)
  }
}

function checkCredentials (token: string, gistId: string): void {
  if (!isValidGithubToken(token)) throw new GithubSyncError('GitHub 토큰 형식이 올바르지 않습니다')
  if (gistId && !isValidGistId(gistId)) throw new GithubSyncError('Gist ID 형식이 올바르지 않습니다')
}

export async function verifyGithubSync (
  token: string,
  gistId?: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ login: string }> {
  const auth = token.trim()
  const id = gistId?.trim() ?? ''
  checkCredentials(auth, id)
  const user = await request({ url: `${API}/user`, token: auth, fetchImpl })
  if (id) await request({ url: `${API}/gists/${id}`, token: auth, fetchImpl })
  return { login: String(user?.login ?? '') }
}

/** 백업 파일이 없으면 null. 큰 파일은 잘려 오므로 raw_url로 다시 받는다 */
async function backupContent (gist: any, fetchImpl: typeof fetch): Promise<string | null> {
  const file = gist?.files?.[GIST_BACKUP_FILENAME]
  if (!file) return null
  if (file.truncated === true && typeof file.raw_url === 'string') {
    return request({ url: file.raw_url, fetchImpl, as: 'text' })
  }
  return typeof file.content === 'string' ? file.content : null
}

export interface GistPushResult {
  gistId: string
  updatedAt: string
  htmlUrl: string
  contentHash: string
}

export async function pushBackupToGist (
  config: GithubSyncConfig,
  backup: BackupFile,
  options: { force?: boolean, fetchImpl?: typeof fetch } = {}
): Promise<GistPushResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  const token = config.token.trim()
  const gistId = config.gistId.trim()
  checkCredentials(token, gistId)

  const content = JSON.stringify(backup)
  if (content.length > BACKUP_MAX_BYTES) throw new GithubSyncError('백업이 너무 커서 올릴 수 없습니다')
  // 메모 등에 비밀값을 붙여 넣은 경우까지 막는다
  const secrets = [token, loadTelegramConfig().botToken].filter(Boolean)
  if (secrets.some(secret => content.includes(secret))) {
    throw new GithubSyncError('백업에 토큰이 들어 있어 올리지 않았습니다. 알람 메모와 배치 이름을 확인해 주세요')
  }

  if (gistId && !options.force) {
    const remote = await request({ url: `${API}/gists/${gistId}`, token, fetchImpl })
    const last = config.lastRemoteUpdatedAt
    // 이 기기에서 주고받은 적 없는 Gist에 백업이 이미 있으면 덮어쓰기 전에 묻는다
    const newer = last ? Date.parse(remote?.updated_at) > Date.parse(last) : Boolean(remote?.files?.[GIST_BACKUP_FILENAME])
    if (newer) {
      const current = await backupContent(remote, fetchImpl)
      if (current !== null && contentHash(current) !== config.lastContentHash) {
        throw new GistConflictError(String(remote.updated_at))
      }
    }
  }

  const files = { [GIST_BACKUP_FILENAME]: { content } }
  const saved = gistId
    ? await request({ url: `${API}/gists/${gistId}`, method: 'PATCH', body: { files }, token, fetchImpl })
    : await request({
      url: `${API}/gists`,
      method: 'POST',
      body: { public: false, description: 'Open Crypto Chart Sync Backup', files },
      token,
      fetchImpl
    })
  return {
    gistId: String(saved.id),
    updatedAt: String(saved.updated_at),
    htmlUrl: String(saved.html_url),
    contentHash: contentHash(content)
  }
}

export async function pullBackupFromGist (
  config: GithubSyncConfig,
  options: { fetchImpl?: typeof fetch } = {}
): Promise<{ backup: BackupFile, updatedAt: string, contentHash: string }> {
  const fetchImpl = options.fetchImpl ?? fetch
  const token = config.token.trim()
  const gistId = config.gistId.trim()
  checkCredentials(token, gistId)
  if (!gistId) throw new GithubSyncError('불러올 Gist ID를 입력해 주세요')
  const gist = await request({ url: `${API}/gists/${gistId}`, token, fetchImpl })
  const content = await backupContent(gist, fetchImpl)
  if (content === null) throw new GithubSyncError('이 Gist에는 백업 파일이 없습니다')
  return { backup: parseBackup(content), updatedAt: String(gist.updated_at), contentHash: contentHash(content) }
}
