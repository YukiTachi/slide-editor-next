// クラウドストレージ連携のエラー分類と利用者向け文言（docs/CLOUD_STORAGE_PLAN.md 2.8）

import type { ProjectCloudLink } from './types'

export type CloudErrorCode =
  | 'unconfigured'
  | 'gis_load_failed'
  | 'popup_blocked'
  | 'consent_denied'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'too_large'
  | 'offline'
  | 'network'
  | 'account_changed'
  | 'link_not_saved'
  | 'unknown'

const DEFAULT_MESSAGES: Record<CloudErrorCode, string> = {
  unconfigured: 'このビルドには Google クライアント ID が設定されていません',
  gis_load_failed: 'Google の認証ライブラリを読み込めませんでした。ネットワークや広告ブロッカーの設定を確認してください',
  popup_blocked: 'ポップアップがブロックされました。このサイトのポップアップを許可してから再度お試しください',
  consent_denied: 'Google アカウントの接続がキャンセルされました',
  unauthorized: 'Google Drive との接続が切れました。再度接続してください',
  forbidden: 'Google Drive へのアクセスが拒否されました（権限または容量の上限）',
  not_found: 'Drive 上にファイルが見つかりません（削除された可能性があります）',
  too_large: 'このアプリのアップロード上限を超えています',
  offline: 'オフラインのため Google Drive に接続できません',
  network: 'Google Drive との通信に失敗しました。時間をおいて再度お試しください',
  account_changed: '接続中の Google アカウントが変わったため操作を中止しました。内容は変更されていません。一覧を更新して再度お試しください',
  link_not_saved: 'Google Drive には保存されましたが、このブラウザへのリンク情報の保存に失敗しました',
  unknown: 'Google Drive でエラーが発生しました',
}

export interface CloudStorageErrorOptions {
  cause?: unknown
  status?: number
  /** link_not_saved: アップロードは成功しているので、そのリンク情報を添える（フックが pendingLinks に保持する） */
  link?: ProjectCloudLink
}

export class CloudStorageError extends Error {
  readonly code: CloudErrorCode
  readonly cause?: unknown
  readonly status?: number
  readonly link?: ProjectCloudLink

  constructor(code: CloudErrorCode, message?: string, options: CloudStorageErrorOptions = {}) {
    super(message || DEFAULT_MESSAGES[code])
    this.name = 'CloudStorageError'
    this.code = code
    this.cause = options.cause
    this.status = options.status
    this.link = options.link
  }

  /** HTTP 応答をエラーに変換する（本文の error.message があれば cause に残す） */
  static async fromResponse(res: Response): Promise<CloudStorageError> {
    let detail: unknown = undefined
    try {
      detail = await res.json()
    } catch {
      // 本文なし・JSON でない
    }
    const status = res.status
    if (status === 401) return new CloudStorageError('unauthorized', undefined, { status, cause: detail })
    if (status === 403) {
      // Google Cloud プロジェクトで Drive API が未有効のときの 403（reason: accessNotConfigured）は利用者の権限の問題ではないので、原因を言い切る
      if (isAccessNotConfigured(detail)) {
        return new CloudStorageError('forbidden', 'Google Drive API がこのアプリの Google Cloud プロジェクトで有効になっていません（運営者側の設定）。有効化してから再度お試しください', { status, cause: detail })
      }
      return new CloudStorageError('forbidden', undefined, { status, cause: detail })
    }
    if (status === 404) return new CloudStorageError('not_found', undefined, { status, cause: detail })
    return new CloudStorageError('unknown', `${DEFAULT_MESSAGES.unknown}（HTTP ${status}）`, { status, cause: detail })
  }
}

/** Drive API の 403 本文から「API 未有効」（accessNotConfigured / SERVICE_DISABLED）を見分ける */
function isAccessNotConfigured(detail: unknown): boolean {
  if (!detail || typeof detail !== 'object') return false
  const err = (detail as { error?: { message?: unknown; errors?: Array<{ reason?: unknown }>; details?: Array<{ reason?: unknown }> } }).error
  if (!err) return false
  const reasons = [...(err.errors ?? []), ...(err.details ?? [])].map(x => String(x?.reason ?? ''))
  if (reasons.some(r => r === 'accessNotConfigured' || r === 'SERVICE_DISABLED')) return true
  const msg = typeof err.message === 'string' ? err.message : ''
  return /has not been used in project|is disabled/i.test(msg)
}

export function isCloudStorageError(e: unknown): e is CloudStorageError {
  return e instanceof CloudStorageError
}

/** 利用者向けの文言。CloudStorageError はそのまま、それ以外は汎用文言 */
export function toUserMessage(e: unknown): string {
  if (isCloudStorageError(e)) return e.message
  if (e instanceof Error && e.message) return e.message
  return DEFAULT_MESSAGES.unknown
}
