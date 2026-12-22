import { Component, Show, createSignal } from 'solid-js'
import type { BackupFile } from '../../storage/backup'
import {
  clearGithubSyncConfig,
  GistConflictError,
  GithubSyncConfig,
  loadGithubSyncConfig,
  pullBackupFromGist,
  pushBackupToGist,
  saveGithubSyncConfig
} from '../../storage/githubGistSync'

export interface CloudSyncSectionProps {
  createBackup: () => BackupFile
  onRestore: (backup: BackupFile, beforeReload: () => void) => boolean
}

const stamp = (iso: string): string => new Date(iso).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })

const CloudSyncSection: Component<CloudSyncSectionProps> = props => {
  const initial = loadGithubSyncConfig()
  const [saved, setSaved] = createSignal<GithubSyncConfig>(initial)
  const [token, setToken] = createSignal(initial.token)
  const [gistId, setGistId] = createSignal(initial.gistId)
  const [busy, setBusy] = createSignal(false)
  const [status, setStatus] = createSignal<{ ok: boolean, text: string } | null>(null)
  const [conflictAt, setConflictAt] = createSignal<string | null>(null)

  /** Gist를 바꾸면 이전 Gist의 동기화 기록은 쓰지 않는다 */
  const config = (): GithubSyncConfig => {
    const base = { token: token().trim(), gistId: gistId().trim() }
    return base.gistId === saved().gistId ? { ...saved(), ...base } : base
  }

  const remember = (next: GithubSyncConfig): boolean => {
    setSaved(next)
    setGistId(next.gistId)
    return saveGithubSyncConfig(next)
  }

  const run = async (task: () => Promise<void>) => {
    if (busy()) return
    setBusy(true)
    setStatus(null)
    setConflictAt(null)
    try {
      await task()
    } catch (e) {
      if (e instanceof GistConflictError) setConflictAt(e.remoteUpdatedAt)
      else setStatus({ ok: false, text: e instanceof Error ? e.message : '동기화에 실패했습니다' })
    } finally {
      setBusy(false)
    }
  }

  const push = (force = false) => run(async () => {
    const current = config()
    const result = await pushBackupToGist(current, props.createBackup(), { force })
    const stored = remember({
      token: current.token,
      gistId: result.gistId,
      lastSyncedAt: new Date().toISOString(),
      lastRemoteUpdatedAt: result.updatedAt,
      lastContentHash: result.contentHash
    })
    setStatus(stored
      ? { ok: true, text: current.gistId ? '클라우드에 저장했습니다' : '비공개 Gist를 만들어 저장했습니다' }
      : { ok: false, text: '올렸지만 이 브라우저에 설정을 저장하지 못했습니다. Gist ID를 복사해 두세요' })
  })

  const pull = () => run(async () => {
    const current = config()
    const result = await pullBackupFromGist(current)
    const applied = props.onRestore(result.backup, () => {
      remember({
        token: current.token,
        gistId: current.gistId,
        lastSyncedAt: new Date().toISOString(),
        lastRemoteUpdatedAt: result.updatedAt,
        lastContentHash: result.contentHash
      })
    })
    if (!applied) setStatus({ ok: true, text: '불러오기를 취소했습니다' })
  })

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(gistId().trim())
      setStatus({ ok: true, text: 'Gist ID를 복사했습니다' })
    } catch {
      setStatus({ ok: false, text: '복사하지 못했습니다. 입력창에서 직접 선택해 주세요' })
    }
  }

  const disconnect = () => {
    clearGithubSyncConfig()
    setSaved({ token: '', gistId: '' })
    setToken('')
    setGistId('')
    setConflictAt(null)
    setStatus({ ok: true, text: '이 브라우저에서 토큰을 지웠습니다. Gist는 그대로 남아 있습니다' })
  }

  return (
    <details class="oc-sync">
      <summary>GitHub 기기 동기화{saved().token ? ' · 연결됨' : ''}</summary>
      <form class="oc-sync-body" onSubmit={e => e.preventDefault()}>
        <input
          name="githubSyncToken"
          type="password"
          autocomplete="off"
          spellcheck={false}
          aria-label="GitHub 토큰"
          placeholder="GitHub 토큰 (gist 권한)"
          value={token()}
          onInput={e => setToken(e.currentTarget.value)}
        />
        <input
          name="githubSyncGistId"
          autocomplete="off"
          spellcheck={false}
          aria-label="Gist ID"
          placeholder="Gist ID (비우면 새로 만듭니다)"
          value={gistId()}
          onInput={e => { setGistId(e.currentTarget.value); setConflictAt(null) }}
        />
        <div class="oc-menu-row">
          <button type="button" disabled={busy() || !token().trim()} onClick={() => push()}>클라우드 저장(Push)</button>
          <button type="button" disabled={busy() || !token().trim() || !gistId().trim()} onClick={pull}>클라우드 불러오기(Pull)</button>
          <button type="button" disabled={!gistId().trim()} onClick={copy}>Gist ID 복사</button>
          <button type="button" disabled={busy() || !(token() || saved().token)} onClick={disconnect}>연결 해제</button>
        </div>
        <Show when={conflictAt()}>
          <div class="oc-sync-conflict" role="alert">
            <span>원격 백업이 이 기기의 마지막 동기화 이후에 바뀌었습니다 ({stamp(conflictAt()!)}).</span>
            <div class="oc-menu-row">
              <button type="button" disabled={busy()} onClick={pull}>원격 먼저 불러오기</button>
              <button type="button" disabled={busy()} onClick={() => push(true)}>현재 기기로 덮어쓰기</button>
            </div>
          </div>
        </Show>
        <Show when={busy()}><div role="status">GitHub과 통신 중…</div></Show>
        <Show when={status()}>
          <div role="status" class={status()!.ok ? 'oc-sync-ok' : 'oc-sync-error'}>{status()!.text}</div>
        </Show>
        <Show when={saved().lastSyncedAt}>
          <div class="oc-sync-note">마지막 동기화 {stamp(saved().lastSyncedAt!)}</div>
        </Show>
        <div class="oc-sync-note">토큰은 이 브라우저에만 저장되며 백업·Gist에는 담기지 않습니다.</div>
        <div class="oc-sync-note">알람을 바꾼 뒤에는 저장(Push)해야 GitHub Actions 알람에 반영됩니다.</div>
      </form>
    </details>
  )
}

export default CloudSyncSection
