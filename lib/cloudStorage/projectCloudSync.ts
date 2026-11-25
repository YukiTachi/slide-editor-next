// ローカルプロジェクトとクラウド上のファイルの同期手順（docs/CLOUD_STORAGE_PLAN.md 2.4 / 2.10 / 2.11 / 4.2）
// confirm や provider は引数で受け取り、Node から差し替えて検証できるようにする

import { applyStoredImagesToHtml, type StoredImages } from '@/lib/imageStorage'
import {
  findProjectByCloudFile,
  saveProject,
  updateProjectCloudLink,
  type ProjectMeta,
} from '@/lib/projectStorage'
import { CloudStorageError, isCloudStorageError } from './cloudStorageErrors'
import type { CloudFileMeta, CloudStorageProvider, CloudUser, ProjectCloudLink } from './types'

const DEFAULT_FILE_STEM = 'スライド'

/** アップロード直前の変換: images/<name> 参照だけを data URI にする（ソースのそれ以外には触れない。2.3 案 A） */
export function prepareHtmlForCloud(html: string, images: StoredImages): string {
  return applyStoredImagesToHtml(html, images)
}

/** プロジェクト名 → Drive 上のファイル名（制御文字を除去し、末尾に .html） */
export function toCloudFileName(projectName: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = projectName.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  const stem = cleaned || DEFAULT_FILE_STEM
  return /\.html?$/i.test(stem) ? stem : `${stem}.html`
}

/** Drive 上のファイル名 → プロジェクト名（末尾の .html / .htm を外す） */
export function toProjectName(fileName: string): string {
  const stem = fileName.replace(/\.html?$/i, '').trim()
  return stem || DEFAULT_FILE_STEM
}

/** Drive 側が最後の同期より新しいか（ISO 8601 UTC の文字列比較） */
export function isRemoteNewer(link: ProjectCloudLink, remote: CloudFileMeta): boolean {
  return remote.modifiedTime > link.remoteModifiedTime
}

export function makeLink(provider: CloudStorageProvider, meta: CloudFileMeta, user: CloudUser): ProjectCloudLink {
  return {
    provider: provider.id,
    fileId: meta.id,
    fileName: meta.name,
    remoteModifiedTime: meta.modifiedTime,
    syncedAt: new Date().toISOString(),
    accountId: user.id,
    accountEmail: user.email,
  }
}

function formatDateTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

// ---------------------------------------------------------------------------
// 実効リンク（2.11）
// ---------------------------------------------------------------------------

export type EffectiveLink =
  | { kind: 'linked'; link: ProjectCloudLink }          // 接続中アカウントの pendingLink、または接続中アカウントの保存済みリンク
  | { kind: 'other-account'; link: ProjectCloudLink }   // 保存済みリンクが別アカウント → 確認のうえ未リンク扱い
  | { kind: 'unlinked' }

/**
 * 優先順位: (1) 接続中アカウントに一致する pendingLinks → (2) 接続中アカウントの保存済みリンク →
 * (3) 別アカウントの保存済みリンク（other-account）→ (4) 未リンク。接続中アカウントと一致しない pendingLinks は無視する
 */
export function resolveEffectiveLink(
  project: ProjectMeta,
  pendingLinks: ReadonlyMap<string, ProjectCloudLink>,
  user: CloudUser
): EffectiveLink {
  const pending = pendingLinks.get(project.id)
  if (pending && pending.accountId === user.id) return { kind: 'linked', link: pending }
  if (project.cloud && project.cloud.accountId === user.id) return { kind: 'linked', link: project.cloud }
  if (project.cloud) return { kind: 'other-account', link: project.cloud }
  return { kind: 'unlinked' }
}

// ---------------------------------------------------------------------------
// アップロード（2.4 / 2.10 / 2.11）
// ---------------------------------------------------------------------------

export interface UploadProjectContext {
  provider: CloudStorageProvider
  token: string
  user: CloudUser
  project: ProjectMeta
  /** ローカルに保存済みの本文（loadProjectContent の戻り値） */
  content: string
  /** slideEditorImages の中身 */
  images: StoredImages
  effectiveLink: EffectiveLink
  /** Drive 上の一覧（全ページ）。同名確認に使う */
  existingFiles: CloudFileMeta[]
  confirm: (message: string) => boolean
}

/**
 * プロジェクトを Drive にアップロードしてリンクを保存する。null はユーザーがキャンセル。
 * アップロード成功後にリンク保存だけ失敗したときは link_not_saved にリンク情報を添えて投げる
 */
export async function uploadProjectToCloud(ctx: UploadProjectContext): Promise<ProjectCloudLink | null> {
  const { provider, token, user, project, confirm } = ctx
  const html = prepareHtmlForCloud(ctx.content, ctx.images)
  const name = toCloudFileName(project.name)

  let target: { fileId: string } | null = null   // null = 新規作成

  if (ctx.effectiveLink.kind === 'other-account') {
    const other = ctx.effectiveLink.link
    const ok = confirm(
      `このプロジェクトは ${other.accountEmail} の Drive にリンクされています。\n接続中の ${user.email} の Drive に新しいファイルとして保存しますか？\n（${other.accountEmail} とのリンクは解除されます）`
    )
    if (!ok) return null
  } else if (ctx.effectiveLink.kind === 'linked') {
    const link = ctx.effectiveLink.link
    try {
      let remote = await provider.getFile(token, link.fileId)
      if (isRemoteNewer(link, remote)) {
        const ok = confirm(
          `Drive 上のファイル「${remote.name}」は ${formatDateTime(remote.modifiedTime)} に別の端末で更新されています。\n現在の内容で上書きしますか？`
        )
        if (!ok) return null
        // 確認ダイアログが開いている間に進んでいないか、送信直前にもう一度確認する
        const again = await provider.getFile(token, link.fileId)
        if (again.modifiedTime !== remote.modifiedTime && isRemoteNewer(link, again)) {
          const okAgain = confirm(
            `確認中に Drive 上のファイルがさらに更新されました（${formatDateTime(again.modifiedTime)}）。\nそれでも現在の内容で上書きしますか？`
          )
          if (!okAgain) return null
        }
        remote = again
      }
      target = { fileId: link.fileId }
    } catch (e) {
      if (!(isCloudStorageError(e) && e.code === 'not_found')) throw e
      const ok = confirm(
        `Drive 上にファイル「${link.fileName}」が見つかりません（削除された可能性があります）。\n新しいファイルとしてアップロードしますか？`
      )
      if (!ok) return null
      target = null
    }
  }

  if (!target) {
    const sameName = ctx.existingFiles.find(f => f.name === name)
    if (sameName) {
      const ok = confirm(`同名のファイル「${name}」が Drive にあります。\n別ファイルとして新しく作成しますか？`)
      if (!ok) return null
    }
  }

  const meta = await provider.uploadFile(token, user.id, {
    fileId: target?.fileId,
    name,
    content: html,
  })

  const link = makeLink(provider, meta, user)
  try {
    updateProjectCloudLink(project.id, link)
  } catch (e) {
    throw new CloudStorageError(
      'link_not_saved',
      'Google Drive には保存されましたが、このブラウザへのリンク情報の保存に失敗しました（ストレージ容量不足の可能性）。\n空き容量を確保してから「🔁 リンクを再試行」を押してください。\n再試行せずに Drive から「📂 開く」と、別のローカルプロジェクトとして保存されます',
      { cause: e, link }
    )
  }
  return link
}

// ---------------------------------------------------------------------------
// 開く（2 段階: prepare → 確認 → commit）（2.4 / 2.10 / 2.11）
// ---------------------------------------------------------------------------

export interface CloudOpenPlan {
  file: CloudFileMeta
  /** ダウンロード済み本文（メモリ保持。まだどこにも書いていない） */
  content: string
  /** 上書き対象のローカル（リンク済み）。null なら新規作成 */
  existing: ProjectMeta | null
  /** existing.updatedAt > existing.cloud.syncedAt */
  localChangedSinceSync: boolean
  /** ダウンロードしたときの接続中アカウント。commit でリンクに書く */
  account: CloudUser
}

/** ダウンロードして計画を作る。localStorage には一切書かない */
export async function prepareCloudOpen(
  provider: CloudStorageProvider,
  token: string,
  file: CloudFileMeta,
  user: CloudUser
): Promise<CloudOpenPlan> {
  const content = await provider.downloadFile(token, file.id)
  const existing = findProjectByCloudFile(provider.id, file.id)
  const localChangedSinceSync = !!(existing?.cloud && existing.updatedAt > existing.cloud.syncedAt)
  return { file, content, existing, localChangedSinceSync, account: user }
}

/** 確認文。確認が不要（エディタが空・新規作成・ローカル変更なし）なら null */
export function buildCloudOpenConfirmMessage(plan: CloudOpenPlan, editorHasContent: boolean): string | null {
  const parts: string[] = []
  if (editorHasContent) parts.push('現在のエディタ内容は失われます。')
  if (plan.existing) {
    parts.push(`このブラウザの「${plan.existing.name}」の保存内容も Drive の内容で置き換えます。`)
    if (plan.localChangedSinceSync && plan.existing.cloud) {
      parts.push(
        `「${plan.existing.name}」には最終同期（${formatDateTime(plan.existing.cloud.syncedAt)}）より後にこのブラウザで保存した変更があります。`
      )
    }
  }
  if (parts.length === 0) return null
  parts.push(`「${plan.file.name}」を読み込みますか？`)
  return parts.join('\n')
}

/**
 * 確定: 本文とリンクを saveProject() の 1 回の一覧書き込みで保存する。
 * 失敗は saveProject 内で巻き戻されるので、呼び出し側はアラートのみでよい（エディタも変えない）
 */
export function commitCloudOpen(
  provider: CloudStorageProvider,
  plan: CloudOpenPlan,
  currentUser: CloudUser
): { project: ProjectMeta; content: string } {
  if (currentUser.id !== plan.account.id) {
    throw new CloudStorageError(
      'account_changed',
      `接続中の Google アカウントが ${currentUser.email} に変わったため読み込みを中止しました。内容は変更されていません。一覧を更新して再度お試しください`
    )
  }
  const link = makeLink(provider, plan.file, plan.account)
  const project = plan.existing
    ? saveProject(plan.content, plan.existing.name, plan.existing.id, { cloud: link })
    : saveProject(plan.content, toProjectName(plan.file.name), undefined, { cloud: link })
  return { project, content: plan.content }
}

// ---------------------------------------------------------------------------
// 削除
// ---------------------------------------------------------------------------

/** Drive 上のファイルをゴミ箱へ移し、リンクしていたローカルの cloud を外す（ローカル本文は残す） */
export async function deleteCloudFile(provider: CloudStorageProvider, token: string, file: CloudFileMeta): Promise<void> {
  await provider.trashFile(token, file.id)
  const linked = findProjectByCloudFile(provider.id, file.id)
  if (linked) {
    try {
      updateProjectCloudLink(linked.id, null)
    } catch (e) {
      console.error('リンク解除に失敗しました:', e)
    }
  }
}
