// クラウドストレージ連携の設定値（docs/CLOUD_STORAGE_PLAN.md 2.5 / 2.7）

/** Google Cloud の OAuth クライアント ID（ビルド時に埋め込まれる公開値。未設定なら機能は「未設定」表示） */
export const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || ''

/** Drive 上に作るフォルダ名 */
export const CLOUD_FOLDER_NAME = 'スライドエディタ'

/**
 * multipart アップロードの本文全体（メタデータ + 境界 + HTML）に対するアプリ側の上限。
 * Google の仕様は「5MB 以下のファイル」が対象。リクエスト全体の上限は明記されていないため、安全側に送信データ全体で判定する
 */
export const MULTIPART_LIMIT_BYTES = 5 * 1024 * 1024

export function isCloudStorageConfigured(): boolean {
  return GOOGLE_CLIENT_ID !== ''
}

/** UTF-8 でのバイト数（日本語は length の約 3 倍になるので文字数では判定しない） */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/** MB 表示。整数 MB は小数なし（5MB）、それ以外は小数 2 桁（6.40MB） */
export function formatMB(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  return Number.isInteger(mb) ? `${mb}MB` : `${mb.toFixed(2)}MB`
}

/** 一覧表示用のファイルサイズ。1MB 未満は KB（3KB のファイルが「0.00MB」にならないように） */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))}KB`
  return formatMB(bytes)
}
