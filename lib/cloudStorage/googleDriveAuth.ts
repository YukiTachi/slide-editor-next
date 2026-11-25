// Google Identity Services（GIS）のトークンモデルによる認可（docs/CLOUD_STORAGE_PLAN.md 2.2）
// - スクリプトはクラウドタブを開いたときに 1 回だけ注入する
// - アクセストークンはこのモジュールの変数（メモリ）にだけ保持し、localStorage には書かない

import { GOOGLE_CLIENT_ID } from './cloudStorageConfig'
import { CloudStorageError } from './cloudStorageErrors'

export const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client'
export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file'

/** 期限のこの秒数前から「失効」扱いにする */
const EXPIRY_MARGIN_MS = 60 * 1000

let gisLoadPromise: Promise<void> | null = null
let accessToken: { value: string; expiresAt: number } | null = null

function getOAuth2(): GoogleOAuth2 | null {
  if (typeof window === 'undefined') return null
  return window.google?.accounts?.oauth2 ?? null
}

/** GIS スクリプトを 1 回だけ注入する。失敗は gis_load_failed */
export function loadGisScript(): Promise<void> {
  if (typeof document === 'undefined') {
    return Promise.reject(new CloudStorageError('gis_load_failed'))
  }
  if (getOAuth2()) return Promise.resolve()
  if (gisLoadPromise) return gisLoadPromise

  gisLoadPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = GIS_SCRIPT_SRC
    script.async = true
    script.defer = true
    script.onload = () => {
      if (getOAuth2()) {
        resolve()
      } else {
        gisLoadPromise = null
        reject(new CloudStorageError('gis_load_failed'))
      }
    }
    script.onerror = () => {
      gisLoadPromise = null
      script.remove()
      reject(new CloudStorageError('gis_load_failed'))
    }
    document.head.appendChild(script)
  })
  return gisLoadPromise
}

/** 有効なトークン（期限の 60 秒前まで）。なければ null */
export function getValidToken(): string | null {
  if (!accessToken) return null
  if (Date.now() >= accessToken.expiresAt - EXPIRY_MARGIN_MS) return null
  return accessToken.value
}

/** メモリ上のトークンを捨てる（401 を受けたとき・切断時） */
export function clearToken(): void {
  accessToken = null
}

export interface RequestTokenOptions {
  /** true: ボタン起点。アカウント選択（初回は同意画面）を出す。false: 既存セッションでの再取得（prompt: ''） */
  interactive: boolean
  /** 非対話のときにアカウント選択を省くためのメールアドレス */
  hint?: string
}

/**
 * アクセストークンを取得してメモリに保持し、その値を返す。
 * GIS の error_callback / callback.error を CloudStorageError に変換する
 */
export async function requestAccessToken(options: RequestTokenOptions): Promise<string> {
  if (!GOOGLE_CLIENT_ID) throw new CloudStorageError('unconfigured')
  await loadGisScript()
  const oauth2 = getOAuth2()
  if (!oauth2) throw new CloudStorageError('gis_load_failed')

  return new Promise<string>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      fn()
    }

    const client = oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: DRIVE_FILE_SCOPE,
      prompt: options.interactive ? 'select_account' : '',
      hint: options.hint,
      callback: (response) => {
        if (!response || !response.access_token) {
          const code = response?.error === 'access_denied' ? 'consent_denied' : 'unknown'
          finish(() => reject(new CloudStorageError(code, undefined, { cause: response })))
          return
        }
        const expiresInSec = Number(response.expires_in) || 3600
        accessToken = { value: response.access_token, expiresAt: Date.now() + expiresInSec * 1000 }
        finish(() => resolve(response.access_token as string))
      },
      error_callback: (error) => {
        const type = error?.type
        const code = type === 'popup_failed_to_open' ? 'popup_blocked'
          : type === 'popup_closed' ? 'consent_denied'
          : 'unknown'
        finish(() => reject(new CloudStorageError(code, undefined, { cause: error })))
      },
    })

    try {
      client.requestAccessToken()
    } catch (e) {
      finish(() => reject(new CloudStorageError('unknown', undefined, { cause: e })))
    }
  })
}

/** 同意を取り消し、メモリのトークンを捨てる */
export async function revokeToken(): Promise<void> {
  const token = accessToken?.value
  accessToken = null
  if (!token) return
  const oauth2 = getOAuth2()
  if (!oauth2) return
  await new Promise<void>((resolve) => {
    try {
      oauth2.revoke(token, () => resolve())
      // revoke のコールバックが呼ばれない実装に備えて保険のタイムアウト
      setTimeout(resolve, 3000)
    } catch {
      resolve()
    }
  })
}
