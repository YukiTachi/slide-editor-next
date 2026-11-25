// Google Identity Services（https://accounts.google.com/gsi/client）のトークンモデルの最小型定義。
// @types パッケージは追加せず、本アプリが使う範囲だけを宣言する（docs/CLOUD_STORAGE_PLAN.md 2.2）

interface GoogleTokenResponse {
  access_token?: string
  expires_in?: number | string
  scope?: string
  token_type?: string
  error?: string
  error_description?: string
}

interface GoogleTokenClientError {
  type: 'popup_failed_to_open' | 'popup_closed' | 'unknown' | string
  message?: string
}

interface GoogleTokenClientConfig {
  client_id: string
  scope: string
  callback: (response: GoogleTokenResponse) => void
  error_callback?: (error: GoogleTokenClientError) => void
  prompt?: '' | 'none' | 'consent' | 'select_account'
  hint?: string
}

interface GoogleTokenClient {
  requestAccessToken(overrides?: { prompt?: '' | 'none' | 'consent' | 'select_account'; hint?: string }): void
}

interface GoogleOAuth2 {
  initTokenClient(config: GoogleTokenClientConfig): GoogleTokenClient
  revoke(accessToken: string, done?: () => void): void
}

interface Window {
  google?: {
    accounts?: {
      oauth2?: GoogleOAuth2
    }
  }
}
