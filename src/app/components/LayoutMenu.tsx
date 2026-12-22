import { Component, For, Show, createSignal, onCleanup, onMount } from 'solid-js'
import { COLOR_PRESETS } from '../../plugins/colorPresets'
import type { BackupFile } from '../../storage/backup'
import { ColorPreset, LayoutMode, LAYOUT_MODES, MAX_LAYOUT_PRESETS, SyncOptions } from '../stores/workspaceStore'
import CloudSyncSection from './CloudSyncSection'

const LAYOUT_LABELS: Record<LayoutMode, string> = { 1: '1', '2h': '2◫', '2v': '2⊟', 3: '3', 4: '4⊞', 6: '6', 8: '8' }

const SYNC_LABELS: Array<{ key: keyof SyncOptions, label: string }> = [
  { key: 'symbol', label: '종목' },
  { key: 'period', label: '주기' },
  { key: 'crosshair', label: '십자선' }
]

export interface PresetSummary {
  id: string
  name: string
}

export interface LayoutMenuProps {
  layout: LayoutMode
  sync: SyncOptions
  colorPreset: ColorPreset
  builtins: PresetSummary[]
  presets: PresetSummary[]
  onLayout: (layout: LayoutMode) => void
  onSync: (key: keyof SyncOptions, value: boolean) => void
  onColorPreset: (preset: ColorPreset) => void
  onLoad: (id: string) => void
  onSave: (name: string) => boolean
  onDuplicate: (id: string) => boolean
  onRename: (id: string, name: string) => void
  onDelete: (id: string) => void
  onExport: () => void
  onImport: (file: File) => void
  createBackup: () => BackupFile
  /** 사용자가 취소하면 false, 저장에 실패하면 던진다 */
  onRestore: (backup: BackupFile, beforeReload: () => void) => boolean
}

const LayoutMenu: Component<LayoutMenuProps> = props => {
  let rootRef: HTMLDivElement | undefined
  let buttonRef: HTMLButtonElement | undefined
  let fileRef: HTMLInputElement | undefined
  const [open, setOpen] = createSignal(false)
  const [position, setPosition] = createSignal({ top: 0, left: 0 })
  const [name, setName] = createSignal('')
  const [editing, setEditing] = createSignal<{ id: string, value: string } | null>(null)
  const [notice, setNotice] = createSignal('')

  onMount(() => {
    const outside = (e: MouseEvent) => {
      if (open() && e.target instanceof Node && !rootRef?.contains(e.target)) setOpen(false)
    }
    window.addEventListener('mousedown', outside, true)
    onCleanup(() => window.removeEventListener('mousedown', outside, true))
  })

  const toggle = () => {
    // 헤더가 가로 스크롤 영역이라 fixed로 띄운다
    const rect = buttonRef!.getBoundingClientRect()
    setPosition({ top: rect.bottom + 4, left: Math.max(8, Math.min(rect.left, window.innerWidth - 300)) })
    setNotice('')
    setOpen(!open())
  }

  const full = () => props.presets.length >= MAX_LAYOUT_PRESETS
  const fullNotice = `배치는 ${MAX_LAYOUT_PRESETS}개까지 저장할 수 있습니다`

  const save = () => {
    if (!name().trim()) return
    if (props.onSave(name())) {
      setName('')
      setNotice('')
    } else {
      setNotice(full() ? fullNotice : '배치를 저장하지 못했습니다')
    }
  }

  const duplicate = (id: string) => setNotice(props.onDuplicate(id) ? '' : fullNotice)

  const submitRename = () => {
    const edit = editing()
    if (!edit) return
    props.onRename(edit.id, edit.value)
    setEditing(null)
  }

  const load = (id: string) => {
    props.onLoad(id)
    setOpen(false)
  }

  return (
    <div class="oc-layout-menu" ref={rootRef}>
      <div class="oc-layout-group" title="화면 분할">
        <For each={LAYOUT_MODES}>
          {mode => (
            <button type="button" class={props.layout === mode ? 'active' : ''} onClick={() => { props.onLayout(mode); setOpen(false) }}>
              {LAYOUT_LABELS[mode]}
            </button>
          )}
        </For>
      </div>
      <button ref={buttonRef} type="button" class={`oc-chip-btn ${open() ? 'active' : ''}`} onClick={toggle}>배치 ▾</button>

      <Show when={open()}>
        <div
          class="oc-menu"
          role="dialog"
          aria-label="배치 · 동기화"
          style={{ top: `${position().top}px`, left: `${position().left}px` }}
          onKeyDown={e => {
            e.stopPropagation()
            if (e.key === 'Escape') setOpen(false)
          }}
        >
          <div class="oc-menu-head">
            <b>배치 · 동기화</b>
            <button type="button" aria-label="배치 메뉴 닫기" onClick={() => setOpen(false)}>×</button>
          </div>
          <div class="oc-menu-title">분할 화면 동기화</div>
          <div class="oc-menu-row">
            <For each={SYNC_LABELS}>
              {item => (
                <label>
                  <input name={`sync-${item.key}`} type="checkbox" checked={props.sync[item.key]} onChange={e => props.onSync(item.key, e.currentTarget.checked)} />
                  {item.label}
                </label>
              )}
            </For>
          </div>

          <div class="oc-menu-title">상승·하락 색</div>
          <div class="oc-menu-row">
            <For each={Object.keys(COLOR_PRESETS) as ColorPreset[]}>
              {preset => (
                <button type="button" class={props.colorPreset === preset ? 'active' : ''} onClick={() => props.onColorPreset(preset)}>
                  {COLOR_PRESETS[preset].label}
                </button>
              )}
            </For>
          </div>

          <div class="oc-menu-title">기본 배치</div>
          <For each={props.builtins}>
            {preset => (
              <div class="oc-menu-item">
                <button type="button" class="name" onClick={() => load(preset.id)}>{preset.name}</button>
                <button type="button" onClick={() => duplicate(preset.id)}>복제</button>
              </div>
            )}
          </For>

          <div class="oc-menu-title">저장한 배치 ({props.presets.length}/{MAX_LAYOUT_PRESETS})</div>
          <For each={props.presets}>
            {preset => (
              <div class="oc-menu-item">
                <Show
                  when={editing()?.id === preset.id}
                  fallback={
                    <>
                      <button type="button" class="name" onClick={() => load(preset.id)}>{preset.name}</button>
                      <button type="button" onClick={() => duplicate(preset.id)}>복제</button>
                      <button type="button" onClick={() => setEditing({ id: preset.id, value: preset.name })}>이름</button>
                      <button
                        type="button"
                        onClick={() => { if (window.confirm(`'${preset.name}' 배치를 삭제할까요?`)) props.onDelete(preset.id) }}
                      >삭제</button>
                    </>
                  }
                >
                  <input
                    name="layoutPresetRename"
                    aria-label="배치 이름 변경"
                    ref={el => setTimeout(() => el.focus())}
                    value={editing()?.value ?? ''}
                    onInput={e => setEditing({ id: preset.id, value: e.currentTarget.value })}
                    onKeyDown={e => { if (!e.isComposing && e.key === 'Enter') submitRename() }}
                  />
                  <button type="button" onClick={submitRename}>저장</button>
                  <button type="button" onClick={() => setEditing(null)}>취소</button>
                </Show>
              </div>
            )}
          </For>
          <div class="oc-menu-item">
            <input
              name="layoutPresetName"
              aria-label="지금 배치 이름"
              placeholder="지금 배치 이름"
              value={name()}
              onInput={e => setName(e.currentTarget.value)}
              onKeyDown={e => { if (!e.isComposing && e.key === 'Enter') save() }}
            />
            <button type="button" onClick={save}>저장</button>
          </div>
          <Show when={notice()}>
            <div class="oc-menu-notice">{notice()}</div>
          </Show>

          <div class="oc-menu-title">전체 백업</div>
          <div class="oc-menu-row">
            <button type="button" onClick={() => props.onExport()}>내보내기</button>
            <button type="button" onClick={() => fileRef?.click()}>불러오기</button>
            <input
              name="backupImportFile"
              aria-label="백업 파일 불러오기"
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={e => {
                const file = e.currentTarget.files?.[0]
                e.currentTarget.value = ''
                if (file) props.onImport(file)
              }}
            />
          </div>

          <CloudSyncSection createBackup={props.createBackup} onRestore={props.onRestore} />
        </div>
      </Show>
    </div>
  )
}

export default LayoutMenu
