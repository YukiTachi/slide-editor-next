'use client'

// Google Drive 連携の状態と操作（docs/CLOUD_STORAGE_PLAN.md 4.3）
// - 接続状態・一覧・処理中フラグ・pendingLinks（アップロード成功後にリンク保存だけ失敗したもの、メモリ）
// - すべての API 呼び出しは runWithAccountGuard でくるみ、401 の再試行とアカウント照合を行う

import { useCallback, useRef, useState } from 'react'
import { runWithAccountGuard } from '@/lib/cloudStorage/authGuard'
import {
  clearCloudStorageCache,
  getAccountHint,
  setAccountHint,
} from '@/lib/cloudStorage/cloudStorageCache'
import { isCloudStorageConfigured } from '@/lib/cloudStorage/cloudStorageConfig'
import { CloudStorageError, isCloudStorageError, toUserMessage } from '@/lib/cloudStorage/cloudStorageErrors'
import {
  clearToken,
  getValidToken,
  loadGisScript,
  requestAccessToken,
  revokeToken,
} from '@/lib/cloudStorage/googleDriveAuth'
import { googleDriveProvider } from '@/lib/cloudStorage/googleDriveProvider'
import {
  buildCloudOpenConfirmMessage,
  commitCloudOpen,
  deleteCloudFile,
  prepareCloudOpen,
  resolveEffectiveLink,
  uploadProjectToCloud,
} from '@/lib/cloudStorage/projectCloudSync'
import type { CloudFileMeta, CloudUser, ProjectCloudLink } from '@/lib/cloudStorage/types'
import { getAllStoredImages } from '@/lib/imageStorage'
import {
  loadProjectContent,
  ProjectSaveError,
  saveProject,
  updateProjectCloudLink,
  type ProjectMeta,
} from '@/lib/projectStorage'

export type CloudStatus = 'unconfigured' | 'disconnected' | 'connecting' | 'connected'

export interface UseCloudStorageOptions {
  /** ステータスバーへの通知 */
  onStatusUpdate?: (message: string) => void
  /** ローカルの一覧（ProjectMeta.cloud）が変わったときに呼ぶ */
  onProjectsChanged?: () => void
}

export interface UseCloudStorageResult {
  status: CloudStatus
  user: CloudUser | null
  files: CloudFileMeta[]
  isBusy: boolean
  error: string | null
  pendingLinks: ReadonlyMap<string, ProjectCloudLink>
  connect: () => Promise<void>
  tryReconnect: () => Promise<void>
  disconnect: () => Promise<void>
  refreshFiles: () => Promise<void>
  uploadProject: (project: ProjectMeta) => Promise<boolean>
  uploadCurrent: (name: string, html: string) => Promise<boolean>
  openFile: (file: CloudFileMeta, editorHasContent: boolean) => Promise<{ project: ProjectMeta; content: string } | null>
  deleteFile: (file: CloudFileMeta) => Promise<boolean>
  canRetryLink: (projectId: string) => boolean
  retryLink: (projectId: string) => boolean
}

const STATUS_OK_MS = 2000
const STATUS_ERROR_MS = 5000

export function useCloudStorage(options: UseCloudStorageOptions = {}): UseCloudStorageResult {
  const { onStatusUpdate, onProjectsChanged } = options
  const provider = googleDriveProvider

  const [status, setStatus] = useState<CloudStatus>(() => (isCloudStorageConfigured() ? 'disconnected' : 'unconfigured'))
  const [user, setUserState] = useState<CloudUser | null>(null)
  const [files, setFiles] = useState<CloudFileMeta[]>([])
  const [isBusy, setIsBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pendingLinks, setPendingLinks] = useState<Map<string, ProjectCloudLink>>(() => new Map())

  // ガード内や非同期処理の途中で最新値を参照するための ref
  const userRef = useRef<CloudUser | null>(null)
  const pendingRef = useRef<Map<string, ProjectCloudLink>>(new Map())
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const setUser = useCallback((u: CloudUser | null) => {
    userRef.current = u
    setUserState(u)
  }, [])

  const setPending = useCallback((next: Map<string, ProjectCloudLink>) => {
    pendingRef.current = next
    setPendingLinks(next)
  }, [])

  const notify = useCallback((message: string, ms: number) => {
    if (!onStatusUpdate) return
    onStatusUpdate(message)
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current)
    statusTimerRef.current = setTimeout(() => onStatusUpdate(''), ms)
  }, [onStatusUpdate])

  const notifyError = useCallback((e: unknown) => {
    const message = toUserMessage(e)
    setError(message)
    notify(message, STATUS_ERROR_MS)
    // 想定内の状態（キャンセル・オフライン・上限超過など）は UI に表示済みなので warn に留め、
    // 原因不明のものだけ error にする（Next の開発オーバーレイがユーザー操作のキャンセルを Issue として数えないように）
    if (isCloudStorageError(e) && e.code !== 'unknown') console.warn('[cloud]', e.code, e.message)
    else console.error('[cloud]', e)
  }, [notify])

  /** 接続直後・アカウント切り替え後の共通処理 */
  const becomeConnected = useCallback(async (token: string, u: CloudUser) => {
    setUser(u)
    setAccountHint(u.email)
    const list = await provider.listFiles(token, u.id)
    setFiles(list)
    setStatus('connected')
    setError(null)
  }, [provider, setUser])

  /**
   * fn(token) を、401 の再試行とアカウント照合つきで実行する。
   * 再取得後も失敗（unauthorized）なら切断状態にする
   */
  const runGuarded = useCallback(async <T,>(fn: (token: string) => Promise<T>): Promise<T> => {
    const current = userRef.current
    if (!current) throw new CloudStorageError('unauthorized')
    try {
      return await runWithAccountGuard(
        {
          getValidToken,
          clearToken,
          requestToken: () => requestAccessToken({ interactive: false, hint: current.email }),
          getUser: (token) => provider.getUser(token),
          expectedAccountId: current.id,
          onAccountChanged: async (u, token) => {
            try {
              await becomeConnected(token, u)
            } catch (e) {
              console.error('[cloud] アカウント切り替え後の一覧更新に失敗:', e)
              setUser(u)
              setFiles([])
            }
            onProjectsChanged?.()
          },
        },
        fn
      )
    } catch (e) {
      if (isCloudStorageError(e) && (e.code === 'unauthorized' || e.code === 'consent_denied' || e.code === 'popup_blocked')) {
        clearToken()
        setUser(null)
        setFiles([])
        setStatus('disconnected')
        throw new CloudStorageError('unauthorized', undefined, { cause: e })
      }
      throw e
    }
  }, [provider, becomeConnected, setUser, onProjectsChanged])

  const connectWith = useCallback(async (interactive: boolean, hint?: string) => {
    setStatus('connecting')
    setError(null)
    try {
      await loadGisScript()
      const token = await requestAccessToken({ interactive, hint })
      const u = await provider.getUser(token)
      await becomeConnected(token, u)
      onProjectsChanged?.()
      return true
    } catch (e) {
      clearToken()
      setUser(null)
      setFiles([])
      setStatus('disconnected')
      throw e
    }
  }, [provider, becomeConnected, setUser, onProjectsChanged])

  const connect = useCallback(async () => {
    if (!isCloudStorageConfigured()) {
      setStatus('unconfigured')
      return
    }
    setIsBusy(true)
    try {
      await connectWith(true)
      notify('Google Drive に接続しました', STATUS_OK_MS)
    } catch (e) {
      notifyError(e)
    } finally {
      setIsBusy(false)
    }
  }, [connectWith, notify, notifyError])

  /** タブを開いたときの非対話再接続。失敗しても何も出さない（GIS の読み込み失敗だけは表示） */
  const tryReconnect = useCallback(async () => {
    if (!isCloudStorageConfigured()) return
    if (userRef.current) return
    try {
      await loadGisScript()
    } catch (e) {
      setError(toUserMessage(e))
      return
    }
    const hint = getAccountHint()
    if (!hint) return
    setIsBusy(true)
    try {
      await connectWith(false, hint)
    } catch (e) {
      console.info('[cloud] 自動再接続はスキップ:', toUserMessage(e))
    } finally {
      setIsBusy(false)
    }
  }, [connectWith])

  const disconnect = useCallback(async () => {
    setIsBusy(true)
    try {
      await revokeToken()
    } finally {
      clearToken()
      clearCloudStorageCache()
      setUser(null)
      setFiles([])
      setError(null)
      setStatus(isCloudStorageConfigured() ? 'disconnected' : 'unconfigured')
      setIsBusy(false)
      onProjectsChanged?.()
      notify('Google Drive との接続を解除しました', STATUS_OK_MS)
    }
  }, [setUser, onProjectsChanged, notify])

  const refreshFiles = useCallback(async () => {
    const current = userRef.current
    if (!current) return
    setIsBusy(true)
    try {
      const list = await runGuarded((token) => provider.listFiles(token, userRef.current!.id))
      setFiles(list)
      setError(null)
    } catch (e) {
      notifyError(e)
    } finally {
      setIsBusy(false)
    }
  }, [provider, runGuarded, notifyError])

  const uploadProject = useCallback(async (project: ProjectMeta): Promise<boolean> => {
    const current = userRef.current
    if (!current) {
      notifyError(new CloudStorageError('unauthorized'))
      return false
    }
    const content = loadProjectContent(project.id)
    if (content === null) {
      notifyError(new CloudStorageError('unknown', `プロジェクト「${project.name}」の内容を読み込めませんでした`))
      return false
    }
    setIsBusy(true)
    onStatusUpdate?.('Google Drive にアップロード中…')
    try {
      const link = await runGuarded(async (token) => {
        const u = userRef.current!
        const existingFiles = await provider.listFiles(token, u.id)
        setFiles(existingFiles)
        return uploadProjectToCloud({
          provider,
          token,
          user: u,
          project,
          content,
          images: getAllStoredImages(),
          effectiveLink: resolveEffectiveLink(project, pendingRef.current, u),
          existingFiles,
          confirm: (message) => window.confirm(message),
        })
      })
      if (!link) {
        notify('', 0)
        return false
      }
      if (pendingRef.current.has(project.id)) {
        const next = new Map(pendingRef.current)
        next.delete(project.id)
        setPending(next)
      }
      setError(null)
      onProjectsChanged?.()
      notify(`プロジェクト「${project.name}」を Google Drive にアップロードしました`, STATUS_OK_MS)
      await refreshFiles()
      return true
    } catch (e) {
      if (isCloudStorageError(e) && e.code === 'link_not_saved' && e.link) {
        const next = new Map(pendingRef.current)
        next.set(project.id, e.link)
        setPending(next)
        onProjectsChanged?.()
        notify(e.message.split('\n')[0], STATUS_ERROR_MS)
        window.alert(e.message)
        await refreshFiles()
        return false
      }
      notifyError(e)
      return false
    } finally {
      setIsBusy(false)
    }
  }, [provider, runGuarded, refreshFiles, notify, notifyError, onStatusUpdate, onProjectsChanged, setPending])

  const uploadCurrent = useCallback(async (name: string, html: string): Promise<boolean> => {
    let project: ProjectMeta
    try {
      project = saveProject(html, name)
    } catch (e) {
      window.alert(e instanceof ProjectSaveError ? e.message : 'プロジェクトの保存に失敗しました')
      return false
    }
    onProjectsChanged?.()
    return uploadProject(project)
  }, [uploadProject, onProjectsChanged])

  const openFile = useCallback(async (file: CloudFileMeta, editorHasContent: boolean) => {
    const current = userRef.current
    if (!current) {
      notifyError(new CloudStorageError('unauthorized'))
      return null
    }
    setIsBusy(true)
    onStatusUpdate?.('Google Drive から読み込み中…')
    try {
      const plan = await runGuarded((token) => prepareCloudOpen(provider, token, file, userRef.current!))
      const message = buildCloudOpenConfirmMessage(plan, editorHasContent)
      if (message && !window.confirm(message)) {
        notify('', 0)
        return null
      }
      const result = commitCloudOpen(provider, plan, userRef.current!)
      setError(null)
      onProjectsChanged?.()
      notify(`「${file.name}」を Google Drive から読み込みました`, STATUS_OK_MS)
      return result
    } catch (e) {
      if (e instanceof ProjectSaveError) {
        notify('', 0)
        window.alert(e.message)
        return null
      }
      notifyError(e)
      return null
    } finally {
      setIsBusy(false)
    }
  }, [provider, runGuarded, notify, notifyError, onStatusUpdate, onProjectsChanged])

  const deleteFile = useCallback(async (file: CloudFileMeta): Promise<boolean> => {
    const current = userRef.current
    if (!current) {
      notifyError(new CloudStorageError('unauthorized'))
      return false
    }
    if (!window.confirm(`Drive 上の「${file.name}」をゴミ箱に移動しますか？\n（Drive のゴミ箱から 30 日間は復元できます。このブラウザの保存内容は残ります）`)) {
      return false
    }
    setIsBusy(true)
    try {
      await runGuarded((token) => deleteCloudFile(provider, token, file))
      setFiles(prev => prev.filter(f => f.id !== file.id))
      setError(null)
      onProjectsChanged?.()
      notify(`「${file.name}」を Drive のゴミ箱に移動しました`, STATUS_OK_MS)
      return true
    } catch (e) {
      notifyError(e)
      return false
    } finally {
      setIsBusy(false)
    }
  }, [provider, runGuarded, notify, notifyError, onProjectsChanged])

  const canRetryLink = useCallback((projectId: string): boolean => {
    const pending = pendingLinks.get(projectId)
    return !!pending && status === 'connected' && !!user && user.id === pending.accountId
  }, [pendingLinks, status, user])

  const retryLink = useCallback((projectId: string): boolean => {
    const pending = pendingRef.current.get(projectId)
    const current = userRef.current
    if (!pending || !current || current.id !== pending.accountId) return false
    try {
      updateProjectCloudLink(projectId, pending)
    } catch (e) {
      window.alert(e instanceof ProjectSaveError ? e.message : 'リンク情報の保存に失敗しました')
      return false
    }
    const next = new Map(pendingRef.current)
    next.delete(projectId)
    setPending(next)
    onProjectsChanged?.()
    notify('リンク情報を保存しました', STATUS_OK_MS)
    return true
  }, [setPending, onProjectsChanged, notify])

  return {
    status,
    user,
    files,
    isBusy,
    error,
    pendingLinks,
    connect,
    tryReconnect,
    disconnect,
    refreshFiles,
    uploadProject,
    uploadCurrent,
    openFile,
    deleteFile,
    canRetryLink,
    retryLink,
  }
}
