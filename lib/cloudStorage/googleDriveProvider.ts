// CloudStorageProvider の Google Drive 実装（docs/CLOUD_STORAGE_PLAN.md 2.1 / 2.3）
// フォルダ ID はアカウントごとに localStorage にキャッシュし、見つからなければ再検索・再作成する

import { isCloudStorageConfigured } from './cloudStorageConfig'
import { clearCachedFolderId, getCachedFolderId, setCachedFolderId } from './cloudStorageCache'
import { isCloudStorageError } from './cloudStorageErrors'
import {
  createFolder,
  downloadHtml,
  findFolder,
  getAbout,
  getFileMeta,
  listHtmlFiles,
  trashFile,
  uploadHtml,
} from './googleDriveClient'
import type { CloudFileMeta, CloudStorageProvider, CloudUploadArgs, CloudUser } from './types'

async function resolveFolderId(token: string, accountId: string, force = false): Promise<string> {
  if (!force) {
    const cached = getCachedFolderId(accountId)
    if (cached) return cached
  }
  const found = await findFolder(token)
  const folderId = found ?? (await createFolder(token))
  setCachedFolderId(accountId, folderId)
  return folderId
}

/** キャッシュしたフォルダ ID が 404 のときだけ 1 回再解決してやり直す */
async function withFolder<T>(token: string, accountId: string, fn: (folderId: string) => Promise<T>): Promise<T> {
  const folderId = await resolveFolderId(token, accountId)
  try {
    return await fn(folderId)
  } catch (e) {
    if (!(isCloudStorageError(e) && e.code === 'not_found')) throw e
    clearCachedFolderId(accountId)
    const fresh = await resolveFolderId(token, accountId, true)
    if (fresh === folderId) throw e
    return await fn(fresh)
  }
}

export class GoogleDriveProvider implements CloudStorageProvider {
  readonly id = 'google-drive' as const

  isConfigured(): boolean {
    return isCloudStorageConfigured()
  }

  getUser(token: string): Promise<CloudUser> {
    return getAbout(token)
  }

  listFiles(token: string, accountId: string): Promise<CloudFileMeta[]> {
    return withFolder(token, accountId, (folderId) => listHtmlFiles(token, folderId))
  }

  getFile(token: string, fileId: string): Promise<CloudFileMeta> {
    return getFileMeta(token, fileId)
  }

  uploadFile(token: string, accountId: string, args: CloudUploadArgs): Promise<CloudFileMeta> {
    if (args.fileId) {
      return uploadHtml(token, { fileId: args.fileId, name: args.name, content: args.content })
    }
    return withFolder(token, accountId, (folderId) => uploadHtml(token, { folderId, name: args.name, content: args.content }))
  }

  downloadFile(token: string, fileId: string): Promise<string> {
    return downloadHtml(token, fileId)
  }

  trashFile(token: string, fileId: string): Promise<void> {
    return trashFile(token, fileId)
  }
}

export const googleDriveProvider = new GoogleDriveProvider()
