// localStorage に残す最小限のキャッシュ（docs/CLOUD_STORAGE_PLAN.md 2.2 / 2.11）
// { provider, accountHint?, folders: { [accountId]: folderId } }。トークンは含めない。

import type { CloudProviderId } from './types'

export const CLOUD_STORAGE_CACHE_KEY = 'slideEditor_cloudStorage_v1'

export interface CloudStorageCache {
  provider: CloudProviderId
  /** 再接続時にアカウント選択画面を省くためのメールアドレス（照合には使わない） */
  accountHint?: string
  /** アカウント ID（permissionId）ごとの「スライドエディタ」フォルダ ID */
  folders: Record<string, string>
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof localStorage !== 'undefined'
}

export function readCloudStorageCache(): CloudStorageCache {
  const empty: CloudStorageCache = { provider: 'google-drive', folders: {} }
  if (!isBrowser()) return empty
  try {
    const raw = localStorage.getItem(CLOUD_STORAGE_CACHE_KEY)
    if (!raw) return empty
    const parsed = JSON.parse(raw) as Partial<CloudStorageCache>
    return {
      provider: 'google-drive',
      accountHint: typeof parsed.accountHint === 'string' ? parsed.accountHint : undefined,
      folders: parsed.folders && typeof parsed.folders === 'object' ? { ...parsed.folders } : {},
    }
  } catch {
    return empty
  }
}

function writeCloudStorageCache(cache: CloudStorageCache): void {
  if (!isBrowser()) return
  try {
    localStorage.setItem(CLOUD_STORAGE_CACHE_KEY, JSON.stringify(cache))
  } catch (e) {
    console.error('クラウド設定のキャッシュ保存に失敗しました:', e)
  }
}

export function getAccountHint(): string | undefined {
  return readCloudStorageCache().accountHint
}

export function setAccountHint(email: string): void {
  const cache = readCloudStorageCache()
  cache.accountHint = email
  writeCloudStorageCache(cache)
}

export function getCachedFolderId(accountId: string): string | undefined {
  return readCloudStorageCache().folders[accountId]
}

export function setCachedFolderId(accountId: string, folderId: string): void {
  const cache = readCloudStorageCache()
  cache.folders[accountId] = folderId
  writeCloudStorageCache(cache)
}

export function clearCachedFolderId(accountId: string): void {
  const cache = readCloudStorageCache()
  delete cache.folders[accountId]
  writeCloudStorageCache(cache)
}

/** 切断時: キー全体を削除する */
export function clearCloudStorageCache(): void {
  if (!isBrowser()) return
  try {
    localStorage.removeItem(CLOUD_STORAGE_CACHE_KEY)
  } catch (e) {
    console.error('クラウド設定のキャッシュ削除に失敗しました:', e)
  }
}
