// トークン取得 → アカウント照合 → 処理、401 で 1 回だけ再試行（docs/CLOUD_STORAGE_PLAN.md 2.11 / 4.3）
// 依存はすべて引数で注入し、Node から検証できるようにする

import { CloudStorageError, isCloudStorageError } from './cloudStorageErrors'
import type { CloudUser } from './types'

export interface AccountGuardDeps {
  /** 有効なトークンがあれば返す（期限切れは null） */
  getValidToken: () => string | null
  /** 非対話でトークンを取得する（失敗は CloudStorageError） */
  requestToken: () => Promise<string>
  /** 401 を受けたときにメモリのトークンを捨てる */
  clearToken: () => void
  /** トークンの持ち主を確認する（about.get） */
  getUser: (token: string) => Promise<CloudUser>
  /** 操作を開始した時点のアカウント ID */
  expectedAccountId: string
  /** 再取得したトークンが別アカウントだったときに呼ばれる（状態の切り替え用）。このあと account_changed が投げられる */
  onAccountChanged?: (user: CloudUser, token: string) => void | Promise<void>
}

function isUnauthorized(e: unknown): boolean {
  return isCloudStorageError(e) && e.code === 'unauthorized'
}

/**
 * fn(token) を実行する。
 * 1. 有効トークンがあればそのまま fn（取得時に照合済み）
 * 2. なければ非対話で取得 → getUser → expectedAccountId と違えば fn を呼ばずに account_changed
 * 3. fn が unauthorized → トークンを捨てて再取得 → 2 と同じ照合 → 同じアカウントなら 1 回だけ fn を再実行。違えば再実行せず account_changed
 * 4. 再取得も失敗ならその例外（unauthorized 等）をそのまま投げる
 */
export async function runWithAccountGuard<T>(
  deps: AccountGuardDeps,
  fn: (token: string) => Promise<T>
): Promise<T> {
  const acquire = async (): Promise<string> => {
    const token = await deps.requestToken()
    const user = await deps.getUser(token)
    if (user.id !== deps.expectedAccountId) {
      await deps.onAccountChanged?.(user, token)
      throw new CloudStorageError(
        'account_changed',
        `接続中の Google アカウントが ${user.email} に変わったため操作を中止しました。内容は変更されていません。一覧を更新して再度お試しください`
      )
    }
    return token
  }

  let token = deps.getValidToken()
  if (!token) token = await acquire()

  try {
    return await fn(token)
  } catch (e) {
    if (!isUnauthorized(e)) throw e
    deps.clearToken()
    const retryToken = await acquire()
    return await fn(retryToken)
  }
}
