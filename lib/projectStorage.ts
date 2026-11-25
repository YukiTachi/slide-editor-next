// プロジェクトファイル管理ユーティリティ

import type { CloudProviderId, ProjectCloudLink } from './cloudStorage/types'

export interface ProjectMeta {
  id: string
  name: string
  updatedAt: string // ISO文字列
  cloud?: ProjectCloudLink // クラウド上のファイルとの対応（任意。docs/CLOUD_STORAGE_PLAN.md 2.4）
}

export interface SaveProjectOptions {
  /**
   * 指定すると本文とリンクを一覧の 1 回の書き込みで保存する（「開く」の確定で使う）。
   * null で解除。省略時は既存の cloud を引き継ぐ
   */
  cloud?: ProjectCloudLink | null
}

/** 保存失敗（容量不足など）。呼び出し元は alert して「保存しました」を出さない */
export class ProjectSaveError extends Error {
  readonly cause?: unknown
  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'ProjectSaveError'
    this.cause = cause
  }
}

const SAVE_FAILED_MESSAGE = 'プロジェクトの保存に失敗しました（ブラウザのストレージ容量不足の可能性があります）'
const RESTORE_FAILED_MESSAGE = 'プロジェクトの保存に失敗し、元の内容の復元にも失敗しました。「📜 履歴」から以前のバージョンを確認してください'

const PROJECTS_KEY = 'slideEditor_projects_v1'
const PROJECT_CONTENT_PREFIX = 'slideEditor_project_'

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof localStorage !== 'undefined'
}

function sortByUpdatedAt(projects: ProjectMeta[]): ProjectMeta[] {
  return projects.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
}

function loadProjectsFromStorage(): ProjectMeta[] {
  if (!isBrowser()) return []
  try {
    const raw = localStorage.getItem(PROJECTS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as ProjectMeta[]
    if (!Array.isArray(parsed)) return []
    // updatedAt の新しい順にソート
    return sortByUpdatedAt(parsed.filter(p => p && p.id && p.name && p.updatedAt))
  } catch {
    return []
  }
}

/** 一覧を書く。失敗は例外（呼び出し側で巻き戻す） */
function writeProjectsToStorage(projects: ProjectMeta[]): void {
  localStorage.setItem(PROJECTS_KEY, JSON.stringify(sortByUpdatedAt([...projects])))
}

export function getProjects(): ProjectMeta[] {
  return loadProjectsFromStorage()
}

function generateProjectId(): string {
  const time = Date.now().toString(36)
  const rand = Math.random().toString(36).slice(2, 8)
  return `proj_${time}_${rand}`
}

/**
 * プロジェクトを保存する。書き込みは「本文 → 一覧」の順で、どちらで失敗しても呼び出し前の状態に戻してから
 * ProjectSaveError を投げる（docs/CLOUD_STORAGE_PLAN.md 2.10）
 */
export function saveProject(
  htmlContent: string,
  name: string,
  existingId?: string,
  options: SaveProjectOptions = {}
): ProjectMeta {
  if (!isBrowser()) {
    throw new ProjectSaveError('ブラウザ環境以外ではプロジェクト保存は利用できません')
  }

  const projects = loadProjectsFromStorage()
  const now = new Date().toISOString()

  const existingIndex = existingId ? projects.findIndex(p => p.id === existingId) : -1
  const existing = existingIndex >= 0 ? projects[existingIndex] : null
  const id = existing ? existing.id : generateProjectId()
  const cloud = options.cloud === undefined ? existing?.cloud : (options.cloud ?? undefined)

  const project: ProjectMeta = { id, name, updatedAt: now }
  if (cloud) project.cloud = cloud

  const nextList = existing
    ? projects.map((p, i) => (i === existingIndex ? project : p))
    : [...projects, project]

  const contentKey = PROJECT_CONTENT_PREFIX + id
  const prevContent = existing ? localStorage.getItem(contentKey) : null

  // (1) 本文。失敗しても一覧はまだ触っていない
  try {
    localStorage.setItem(contentKey, htmlContent)
  } catch (e) {
    console.error('プロジェクト内容の保存に失敗しました:', e)
    throw new ProjectSaveError(SAVE_FAILED_MESSAGE, e)
  }

  // (2) 一覧。失敗したら本文を元に戻す（新規は削除、上書きは旧本文を書き戻す）
  try {
    writeProjectsToStorage(nextList)
  } catch (e) {
    console.error('プロジェクト一覧の保存に失敗しました:', e)
    try {
      if (prevContent === null) {
        localStorage.removeItem(contentKey)
      } else {
        localStorage.setItem(contentKey, prevContent)
      }
    } catch (restoreError) {
      console.error('保存失敗後の本文の復元にも失敗しました:', restoreError)
      throw new ProjectSaveError(RESTORE_FAILED_MESSAGE, e)
    }
    throw new ProjectSaveError(SAVE_FAILED_MESSAGE, e)
  }

  return project
}

export function loadProjectContent(id: string): string | null {
  if (!isBrowser()) return null
  try {
    const content = localStorage.getItem(PROJECT_CONTENT_PREFIX + id)
    return content ?? null
  } catch (e) {
    console.error('プロジェクト内容の読み込みに失敗しました:', e)
    return null
  }
}

/**
 * クラウドリンクだけを更新する（一覧のみ書く。本文は触らない）。失敗は ProjectSaveError。
 * 対象プロジェクトがなければ何もしない
 */
export function updateProjectCloudLink(id: string, link: ProjectCloudLink | null): void {
  if (!isBrowser()) return
  const projects = loadProjectsFromStorage()
  const index = projects.findIndex(p => p.id === id)
  if (index < 0) return
  const current = projects[index]
  const next: ProjectMeta = { id: current.id, name: current.name, updatedAt: current.updatedAt }
  if (link) next.cloud = link
  projects[index] = next
  try {
    writeProjectsToStorage(projects)
  } catch (e) {
    console.error('クラウドリンクの保存に失敗しました:', e)
    throw new ProjectSaveError('リンク情報の保存に失敗しました（ブラウザのストレージ容量不足の可能性があります）', e)
  }
}

/** クラウド上のファイル ID にリンクしているローカルプロジェクト */
export function findProjectByCloudFile(provider: CloudProviderId, fileId: string): ProjectMeta | null {
  return loadProjectsFromStorage().find(p => p.cloud?.provider === provider && p.cloud.fileId === fileId) ?? null
}

export function deleteProject(id: string): void {
  if (!isBrowser()) return
  const projects = loadProjectsFromStorage().filter(p => p.id !== id)
  try {
    writeProjectsToStorage(projects)
  } catch (e) {
    console.error('プロジェクト一覧の保存に失敗しました:', e)
  }
  try {
    localStorage.removeItem(PROJECT_CONTENT_PREFIX + id)
    // バージョン履歴も削除
    const { deleteAllVersions } = require('./versionStorage')
    deleteAllVersions(id)
  } catch (e) {
    console.error('プロジェクト削除時に内容の削除に失敗しました:', e)
  }
}
