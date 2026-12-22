import { describe, expect, it, vi } from 'vitest'
import { saveTelegramConfig, TELEGRAM_KEY } from '../src/alerts/channels/telegram'
import { createBackup, NEVER_BACKUP_KEYS, parseBackup, restoreBackup } from '../src/storage/backup'
import {
  clearGithubSyncConfig,
  GIST_BACKUP_FILENAME,
  GistConflictError,
  GITHUB_SYNC_KEY,
  GithubSyncConfig,
  loadGithubSyncConfig,
  pullBackupFromGist,
  pushBackupToGist,
  saveGithubSyncConfig,
  verifyGithubSync
} from '../src/storage/githubGistSync'
import { INDICATOR_TEMPLATES_KEY, loadIndicatorTemplates, MAX_INDICATOR_TEMPLATES } from '../src/storage/indicatorTemplates'
import { MemoryStorage } from './helpers/memoryStorage'

const PREFIX = 'open-crypto-chart-terminal'
const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
const BOT_TOKEN = '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ012345'
const T1 = '2026-01-01T00:00:00Z'
const T2 = '2026-01-02T00:00:00Z'

const template = (id: string, name: string) => ({ id, name, state: { main: [{ name: 'EMA', calcParams: [20] }], sub: [] } })

const emptyBackup = () => createBackup(PREFIX, new MemoryStorage())

const reply = (body: unknown, status = 200): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })

const gist = (content: string, updatedAt = T1, extra: Record<string, unknown> = {}) => ({
  id: 'abc123',
  updated_at: updatedAt,
  html_url: 'https://gist.github.com/abc123',
  files: { [GIST_BACKUP_FILENAME]: { content, ...extra } }
})

/** 순서대로 응답하고 보낸 요청을 기록한다 */
function fakeFetch (...responses: Response[]) {
  const calls: Array<{ url: string, init: RequestInit }> = []
  const impl = (async (url: any, init: any) => {
    calls.push({ url: String(url), init })
    return responses.shift() ?? reply({}, 500)
  }) as typeof fetch
  return { impl, calls }
}

const bodyOf = (init: RequestInit): any => JSON.parse(String(init.body))

describe('GitHub sync config', () => {
  it('saves, loads and clears, ignoring broken data', () => {
    const storage = new MemoryStorage()
    saveGithubSyncConfig({ token: TOKEN, gistId: 'abc', lastSyncedAt: T1 }, storage)
    expect(loadGithubSyncConfig(storage)).toEqual({ token: TOKEN, gistId: 'abc', lastSyncedAt: T1 })
    storage.setItem(GITHUB_SYNC_KEY, '{bad')
    expect(loadGithubSyncConfig(storage)).toEqual({ token: '', gistId: '' })
    clearGithubSyncConfig(storage)
    expect(storage.getItem(GITHUB_SYNC_KEY)).toBeNull()
  })
})

describe('pushBackupToGist', () => {
  it('creates a secret gist when there is no id', async () => {
    const fetcher = fakeFetch(reply(gist('{}'), 201))
    const result = await pushBackupToGist({ token: TOKEN, gistId: '' }, emptyBackup(), { fetchImpl: fetcher.impl })
    expect(result).toMatchObject({ gistId: 'abc123', updatedAt: T1, htmlUrl: 'https://gist.github.com/abc123' })
    expect(fetcher.calls).toHaveLength(1)
    expect(fetcher.calls[0].url).toBe('https://api.github.com/gists')
    expect(fetcher.calls[0].init.method).toBe('POST')
    expect(bodyOf(fetcher.calls[0].init).public).toBe(false)
    expect(bodyOf(fetcher.calls[0].init).description).toBe('Open Crypto Chart Sync Backup')
    expect((fetcher.calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('patches an existing gist after checking that the remote did not move', async () => {
    const fetcher = fakeFetch(reply(gist('{}', T1)), reply(gist('{}', T2)))
    const config = { token: TOKEN, gistId: 'abc123', lastRemoteUpdatedAt: T1 }
    const result = await pushBackupToGist(config, emptyBackup(), { fetchImpl: fetcher.impl })
    expect(result.updatedAt).toBe(T2)
    expect(fetcher.calls.map(c => c.init.method)).toEqual(['GET', 'PATCH'])
  })

  it('reports a conflict when the remote backup changed, and overwrites with force', async () => {
    const config = { token: TOKEN, gistId: 'abc123', lastRemoteUpdatedAt: T1, lastContentHash: 'old' }
    const blocked = fakeFetch(reply(gist('{"other":1}', T2)))
    const error = await pushBackupToGist(config, emptyBackup(), { fetchImpl: blocked.impl }).catch(e => e)
    expect(error).toBeInstanceOf(GistConflictError)
    expect(error.remoteUpdatedAt).toBe(T2)
    expect(blocked.calls).toHaveLength(1)

    const forced = fakeFetch(reply(gist('{}', T2)))
    await pushBackupToGist(config, emptyBackup(), { force: true, fetchImpl: forced.impl })
    expect(forced.calls.map(c => c.init.method)).toEqual(['PATCH'])
  })

  it('is not a conflict when only the alert state file moved the gist forward', async () => {
    const first = fakeFetch(reply(gist('{}', T1), 201))
    const backup = emptyBackup()
    const created = await pushBackupToGist({ token: TOKEN, gistId: '' }, backup, { fetchImpl: first.impl })
    const config: GithubSyncConfig = {
      token: TOKEN, gistId: created.gistId, lastRemoteUpdatedAt: created.updatedAt, lastContentHash: created.contentHash
    }
    const second = fakeFetch(reply(gist(JSON.stringify(backup), T2)), reply(gist('{}', T2)))
    await pushBackupToGist(config, backup, { fetchImpl: second.impl })
    expect(second.calls.map(c => c.init.method)).toEqual(['GET', 'PATCH'])
  })

  it('asks before overwriting a gist this device never synced with', async () => {
    const fetcher = fakeFetch(reply(gist('{"other":1}', T1)))
    await expect(pushBackupToGist({ token: TOKEN, gistId: 'abc123' }, emptyBackup(), { fetchImpl: fetcher.impl }))
      .rejects.toBeInstanceOf(GistConflictError)
  })

  it('never sends the GitHub or Telegram secrets', async () => {
    const storage = new MemoryStorage()
    saveGithubSyncConfig({ token: TOKEN, gistId: 'abc123' }, storage)
    saveTelegramConfig({ enabled: true, botToken: BOT_TOKEN, chatId: '42' }, storage)
    expect(NEVER_BACKUP_KEYS).toEqual(expect.arrayContaining([TELEGRAM_KEY, GITHUB_SYNC_KEY]))
    const backup = createBackup(PREFIX, storage)
    const fetcher = fakeFetch(reply(gist('{}'), 201))
    await pushBackupToGist({ token: TOKEN, gistId: '' }, backup, { fetchImpl: fetcher.impl })
    for (const text of [JSON.stringify(backup), String(fetcher.calls[0].init.body)]) {
      for (const secret of [TOKEN, BOT_TOKEN, GITHUB_SYNC_KEY, TELEGRAM_KEY]) expect(text).not.toContain(secret)
    }
  })

  it('refuses to upload a backup that contains a token pasted into user text', async () => {
    const backup = { ...emptyBackup(), indicatorTemplates: [template('t1', TOKEN)] }
    const fetcher = fakeFetch()
    await expect(pushBackupToGist({ token: TOKEN, gistId: '' }, backup, { fetchImpl: fetcher.impl })).rejects.toThrow('토큰')
    expect(fetcher.calls).toHaveLength(0)
  })

  it('turns HTTP and network failures into Korean messages', async () => {
    for (const [status, text] of [[401, '만료'], [403, '권한'], [404, '찾을 수 없습니다']] as const) {
      const fetcher = fakeFetch(reply({}, status))
      await expect(verifyGithubSync(TOKEN, 'abc123', fetcher.impl)).rejects.toThrow(text)
    }
    const offline = (async () => { throw new TypeError(`failed ${TOKEN}`) }) as typeof fetch
    await expect(verifyGithubSync(TOKEN, undefined, offline)).rejects.toThrow('연결하지 못했습니다')
    await expect(verifyGithubSync('bad token\n', undefined, offline)).rejects.toThrow('형식')
    await expect(verifyGithubSync(TOKEN, '../user', offline)).rejects.toThrow('Gist ID')
  })

  it('gives up after 15 seconds', async () => {
    vi.useFakeTimers()
    try {
      const hang = ((_: unknown, init: RequestInit) => new Promise((resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new Error('aborted')))
      })) as typeof fetch
      const pending = expect(verifyGithubSync(TOKEN, undefined, hang)).rejects.toThrow('15초')
      await vi.advanceTimersByTimeAsync(15_000)
      await pending
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('pullBackupFromGist', () => {
  const config = { token: TOKEN, gistId: 'abc123' }

  it('parses the backup file', async () => {
    const backup = emptyBackup()
    const fetcher = fakeFetch(reply(gist(JSON.stringify(backup), T2)))
    const result = await pullBackupFromGist(config, { fetchImpl: fetcher.impl })
    expect(result.updatedAt).toBe(T2)
    expect(result.backup.exportedAt).toBe(backup.exportedAt)
  })

  it('follows raw_url for a truncated file without sending the token there', async () => {
    const rawUrl = 'https://gist.githubusercontent.com/u/abc123/raw/x'
    const fetcher = fakeFetch(
      reply(gist('{"app"', T1, { truncated: true, raw_url: rawUrl })),
      reply(JSON.stringify(emptyBackup()))
    )
    await pullBackupFromGist(config, { fetchImpl: fetcher.impl })
    expect(fetcher.calls[1].url).toBe(rawUrl)
    expect(fetcher.calls[1].init.headers).toBeUndefined()
  })

  it('rejects a gist without the backup file and a broken backup', async () => {
    const empty = fakeFetch(reply({ updated_at: T1, files: {} }))
    await expect(pullBackupFromGist(config, { fetchImpl: empty.impl })).rejects.toThrow('백업 파일이 없습니다')
    const broken = fakeFetch(reply(gist('nope')))
    await expect(pullBackupFromGist(config, { fetchImpl: broken.impl })).rejects.toThrow('손상')
  })
})

describe('indicator templates in backups', () => {
  const seeded = (...list: unknown[]) => {
    const storage = new MemoryStorage()
    storage.setItem(INDICATOR_TEMPLATES_KEY, JSON.stringify(list))
    return storage
  }

  it('round-trips and merges with the backup winning on the same id or name', () => {
    const backup = parseBackup(JSON.stringify(createBackup(PREFIX, seeded(template('a', '추세'), template('b', '단타')))))
    const target = seeded(template('a', '옛 이름'), template('z', '단타'), template('c', '남길 것'))
    restoreBackup(backup, PREFIX, target)
    expect(loadIndicatorTemplates(target).map(t => [t.id, t.name])).toEqual([['a', '추세'], ['b', '단타'], ['c', '남길 것']])
  })

  it('keeps the template limit', () => {
    const many = Array.from({ length: MAX_INDICATOR_TEMPLATES }, (_, i) => template(`b${i}`, `백업${i}`))
    const target = seeded(template('c', '현재'))
    restoreBackup(createBackup(PREFIX, seeded(...many)), PREFIX, target)
    expect(loadIndicatorTemplates(target)).toHaveLength(MAX_INDICATOR_TEMPLATES)
    expect(loadIndicatorTemplates(target)[0].id).toBe('b0')
  })

  it('accepts an old backup without templates and leaves current ones alone', () => {
    const old: any = emptyBackup()
    delete old.indicatorTemplates
    const target = seeded(template('c', '현재'))
    restoreBackup(parseBackup(JSON.stringify(old)), PREFIX, target)
    expect(loadIndicatorTemplates(target).map(t => t.id)).toEqual(['c'])
  })

  it('rejects malformed templates', () => {
    for (const bad of [{}, [{ id: 'a' }], [{ id: 'a', name: 'x', state: { main: [{}], sub: [] } }]]) {
      expect(() => parseBackup(JSON.stringify({ ...emptyBackup(), indicatorTemplates: bad }))).toThrow('지표 템플릿')
    }
  })
})
