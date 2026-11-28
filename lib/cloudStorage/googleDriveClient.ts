// Google Drive REST v3 を fetch で直接呼ぶ薄いクライアント（docs/CLOUD_STORAGE_PLAN.md 4.1）
// 使う API は about.get / files.list / files.create|update(multipart) / files.get(alt=media) / files.update(trashed) の 6 種類

import { CLOUD_FOLDER_NAME, MULTIPART_LIMIT_BYTES, byteLength, formatMB } from './cloudStorageConfig'
import { CloudStorageError } from './cloudStorageErrors'
import type { CloudFileMeta, CloudUser } from './types'

const API_BASE = 'https://www.googleapis.com/drive/v3'
const UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3'
const FOLDER_MIME = 'application/vnd.google-apps.folder'
const HTML_MIME = 'text/html'
// trashed: ゴミ箱に入れただけのファイルも files.get は 200 で返すため、取得して自前で 404 相当に倒す
const FILE_FIELDS = 'id,name,modifiedTime,size,trashed'

export const APP_PROPERTY_KEY = 'slideEditor'
export const APP_PROPERTY_FOLDER = 'folder'
export const APP_PROPERTY_PROJECT = 'project'

interface DriveFileResource {
  id: string
  name: string
  modifiedTime?: string
  size?: string | number
  trashed?: boolean
}

function toMeta(file: DriveFileResource): CloudFileMeta {
  const size = file.size === undefined ? undefined : Number(file.size)
  return {
    id: file.id,
    name: file.name,
    modifiedTime: file.modifiedTime ?? '',
    size: Number.isFinite(size as number) ? (size as number) : undefined,
  }
}

/** Drive の q パラメータ内で使う文字列リテラルのエスケープ */
function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

async function driveFetch(token: string, url: string, init: RequestInit = {}): Promise<Response> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new CloudStorageError('offline')
  }
  let res: Response
  try {
    res = await fetch(url, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` },
    })
  } catch (e) {
    throw new CloudStorageError('network', undefined, { cause: e })
  }
  if (!res.ok) throw await CloudStorageError.fromResponse(res)
  return res
}

/** 接続ユーザー。permissionId を安定した ID として使う */
export async function getAbout(token: string): Promise<CloudUser> {
  const res = await driveFetch(token, `${API_BASE}/about?fields=${encodeURIComponent('user(displayName,emailAddress,permissionId)')}`)
  const data = (await res.json()) as { user?: { displayName?: string; emailAddress?: string; permissionId?: string } }
  const user = data.user ?? {}
  if (!user.permissionId) throw new CloudStorageError('unknown', 'Google アカウント情報を取得できませんでした', { cause: data })
  return { id: user.permissionId, email: user.emailAddress ?? '', displayName: user.displayName ?? '' }
}

/** 「スライドエディタ」フォルダを検索（drive.file ではアプリが作ったものだけが見える）。なければ null */
export async function findFolder(token: string, name: string = CLOUD_FOLDER_NAME): Promise<string | null> {
  const q = `mimeType=${quote(FOLDER_MIME)} and name=${quote(name)} and trashed=false`
  const res = await driveFetch(token, `${API_BASE}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent('files(id)')}&pageSize=10`)
  const data = (await res.json()) as { files?: { id: string }[] }
  return data.files?.[0]?.id ?? null
}

export async function createFolder(token: string, name: string = CLOUD_FOLDER_NAME): Promise<string> {
  const res = await driveFetch(token, `${API_BASE}/files?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, appProperties: { [APP_PROPERTY_KEY]: APP_PROPERTY_FOLDER } }),
  })
  const data = (await res.json()) as { id: string }
  return data.id
}

/** フォルダ内の HTML ファイル一覧。nextPageToken がなくなるまで全ページを取得する */
export async function listHtmlFiles(token: string, folderId: string): Promise<CloudFileMeta[]> {
  const q = `${quote(folderId)} in parents and trashed=false and mimeType=${quote(HTML_MIME)}`
  const base = `${API_BASE}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent(`nextPageToken,files(${FILE_FIELDS})`)}&orderBy=${encodeURIComponent('modifiedTime desc')}&pageSize=100`
  const all: CloudFileMeta[] = []
  let pageToken: string | undefined
  do {
    const url = pageToken ? `${base}&pageToken=${encodeURIComponent(pageToken)}` : base
    const res = await driveFetch(token, url)
    const data = (await res.json()) as { files?: DriveFileResource[]; nextPageToken?: string }
    for (const f of data.files ?? []) all.push(toMeta(f))
    pageToken = data.nextPageToken
  } while (pageToken)
  return all
}

/**
 * ファイルのメタデータ。Drive の UI で「削除」したファイルはゴミ箱に入るだけで
 * files.get は 200 + trashed: true を返す（404 は完全削除のときだけ）。
 * ゴミ箱内のファイルに上書きしても一覧（trashed=false）に出ないので、ここで not_found に倒す。
 */
export async function getFileMeta(token: string, fileId: string): Promise<CloudFileMeta> {
  const res = await driveFetch(token, `${API_BASE}/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(FILE_FIELDS)}`)
  const file = (await res.json()) as DriveFileResource
  if (file.trashed) throw new CloudStorageError('not_found', undefined, { status: 404 })
  return toMeta(file)
}

/**
 * multipart/related の本文を組み立てる（純粋関数）。
 * --boundary / JSON メタデータ / --boundary / HTML 本文 / --boundary--
 */
export function buildMultipartBody(metadata: object, content: string, boundary: string): string {
  return [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${HTML_MIME}; charset=UTF-8`,
    '',
    content,
    `--${boundary}--`,
    '',
  ].join('\r\n')
}

function generateBoundary(): string {
  return `slide_editor_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`
}

export interface UploadHtmlArgs {
  fileId?: string
  folderId?: string   // 新規作成時の親フォルダ
  name: string
  content: string
}

/**
 * HTML を multipart でアップロードする。fileId があれば PATCH（更新）、なければ POST（新規）。
 * 送信前に multipart 本文全体のバイト数を MULTIPART_LIMIT_BYTES と比較し、超えていれば too_large（fetch は呼ばない）
 */
export async function uploadHtml(token: string, args: UploadHtmlArgs): Promise<CloudFileMeta> {
  const metadata: Record<string, unknown> = args.fileId
    ? { name: args.name }
    : {
        name: args.name,
        mimeType: HTML_MIME,
        parents: args.folderId ? [args.folderId] : undefined,
        appProperties: { [APP_PROPERTY_KEY]: APP_PROPERTY_PROJECT },
      }
  const boundary = generateBoundary()
  const body = buildMultipartBody(metadata, args.content, boundary)
  const bytes = byteLength(body)
  if (bytes > MULTIPART_LIMIT_BYTES) {
    throw new CloudStorageError(
      'too_large',
      `このアプリのアップロード上限（送信データ全体 ${formatMB(MULTIPART_LIMIT_BYTES)}）を超えています（送信サイズ ${formatMB(bytes)}）。画像を小さくするか枚数を減らしてください`
    )
  }
  const url = args.fileId
    ? `${UPLOAD_BASE}/files/${encodeURIComponent(args.fileId)}?uploadType=multipart&fields=${encodeURIComponent(FILE_FIELDS)}`
    : `${UPLOAD_BASE}/files?uploadType=multipart&fields=${encodeURIComponent(FILE_FIELDS)}`
  const res = await driveFetch(token, url, {
    method: args.fileId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  })
  return toMeta((await res.json()) as DriveFileResource)
}

export async function downloadHtml(token: string, fileId: string): Promise<string> {
  const res = await driveFetch(token, `${API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`)
  return await res.text()
}

/** ゴミ箱へ（Drive 側で 30 日間復元可） */
export async function trashFile(token: string, fileId: string): Promise<void> {
  await driveFetch(token, `${API_BASE}/files/${encodeURIComponent(fileId)}?fields=id`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ trashed: true }),
  })
}
