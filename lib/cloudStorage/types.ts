// クラウドストレージ連携の型定義（docs/CLOUD_STORAGE_PLAN.md 2.1 / 2.4 / 2.11）

export type CloudProviderId = 'google-drive'

/** クラウド上のファイルのメタ情報 */
export interface CloudFileMeta {
  id: string
  name: string            // Drive 上のファイル名（例: 勉強会スライド.html）
  modifiedTime: string    // ISO 8601（Drive 側の最終更新）
  size?: number           // バイト
}

/** 接続中のアカウント */
export interface CloudUser {
  /** プロバイダ内で安定した利用者 ID（Google Drive: about.get の user.permissionId）。メールアドレスは変わり得るので照合は ID で行う */
  id: string
  email: string
  displayName: string
}

/** ローカルプロジェクトとクラウド上のファイルの対応（ProjectMeta.cloud） */
export interface ProjectCloudLink {
  provider: CloudProviderId
  fileId: string
  fileName: string
  remoteModifiedTime: string   // 最後に同期した時点の Drive 側 modifiedTime（競合判定用）
  syncedAt: string             // この端末で最後にアップロード／ダウンロードした時刻（表示用）
  accountId: string            // アップロード／ダウンロードしたアカウント（CloudUser.id）。別アカウントで接続中は照合に使う
  accountEmail: string         // 表示用
}

/** アップロード引数 */
export interface CloudUploadArgs {
  fileId?: string              // 指定時は既存ファイルの更新（PATCH）
  name: string
  content: string
}

/**
 * クラウドストレージの抽象。認可（トークン取得）は別モジュールが担い、
 * 各メソッドはアクセストークンを受け取る（フックの withAuth がまとめて面倒を見る）。
 */
export interface CloudStorageProvider {
  readonly id: CloudProviderId
  isConfigured(): boolean
  getUser(token: string): Promise<CloudUser>
  listFiles(token: string, accountId: string): Promise<CloudFileMeta[]>
  getFile(token: string, fileId: string): Promise<CloudFileMeta>
  uploadFile(token: string, accountId: string, args: CloudUploadArgs): Promise<CloudFileMeta>
  downloadFile(token: string, fileId: string): Promise<string>
  trashFile(token: string, fileId: string): Promise<void>
}
