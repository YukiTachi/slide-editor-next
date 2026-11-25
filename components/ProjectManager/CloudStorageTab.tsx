'use client'

// 「☁️ Google Drive」タブ（docs/CLOUD_STORAGE_PLAN.md 2.6）

import { useEffect, useState } from 'react'
import styles from './ProjectManagerModal.module.css'
import type { UseCloudStorageResult } from '@/hooks/useCloudStorage'
import { findProjectByCloudFile, type ProjectMeta } from '@/lib/projectStorage'
import { formatFileSize } from '@/lib/cloudStorage/cloudStorageConfig'
import type { CloudFileMeta } from '@/lib/cloudStorage/types'

interface CloudStorageTabProps {
  cloud: UseCloudStorageResult
  projects: ProjectMeta[]
  htmlContent: string
  defaultName: string
  /** 「開く」が確定したとき（エディタへの反映とモーダルを閉じるのは呼び出し側） */
  onOpened: (project: ProjectMeta, content: string) => void
}

function formatDateTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

export default function CloudStorageTab({ cloud, projects, htmlContent, defaultName, onOpened }: CloudStorageTabProps) {
  const [uploadName, setUploadName] = useState(defaultName)

  useEffect(() => {
    setUploadName(defaultName)
  }, [defaultName])

  const linkedLocalName = (file: CloudFileMeta): string | null => {
    const local = findProjectByCloudFile('google-drive', file.id)
    if (!local) return null
    // projects は表示の鮮度合わせ（findProjectByCloudFile は localStorage を直接読む）
    const fresh = projects.find(p => p.id === local.id)
    return (fresh ?? local).name
  }

  const handleUploadCurrent = async () => {
    const trimmed = uploadName.trim()
    if (!trimmed) {
      alert('プロジェクト名を入力してください')
      return
    }
    if (!htmlContent.trim()) {
      if (!confirm('エディタが空のようです。この状態で保存しますか？')) return
    }
    await cloud.uploadCurrent(trimmed, htmlContent)
  }

  const handleOpen = async (file: CloudFileMeta) => {
    const result = await cloud.openFile(file, htmlContent.trim().length > 0)
    if (result) onOpened(result.project, result.content)
  }

  if (cloud.status === 'unconfigured') {
    return (
      <div className={styles.cloudSection}>
        <div className={styles.cloudNotice}>
          このビルドには Google クライアント ID（<code>NEXT_PUBLIC_GOOGLE_CLIENT_ID</code>）が設定されていません。<br />
          設定手順は <code>docs/GOOGLE_DRIVE_SETUP.md</code> を参照してください。
        </div>
      </div>
    )
  }

  if (cloud.status !== 'connected') {
    return (
      <div className={styles.cloudSection}>
        <div className={styles.cloudNotice}>
          Google アカウントで接続すると、保存済みプロジェクトを Google Drive の「スライドエディタ」フォルダに保存・読み込みできます。<br />
          このアプリが作成したファイルだけにアクセスします（<code>drive.file</code>）。
        </div>
        <div className={styles.cloudActions}>
          <button
            className={styles.btn}
            onClick={() => cloud.connect()}
            disabled={cloud.isBusy || cloud.status === 'connecting'}
          >
            {cloud.status === 'connecting' ? '接続中…' : '🔐 Google アカウントで接続'}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.cloudSection}>
      <div className={styles.cloudHeader}>
        <div className={styles.cloudUser}>
          ☁️ 接続中: <strong>{cloud.user?.email}</strong>
        </div>
        <div className={styles.cloudActions}>
          <button className={`${styles.btn} ${styles.smallBtn}`} onClick={() => cloud.refreshFiles()} disabled={cloud.isBusy}>
            🔄 一覧を更新
          </button>
          <button className={`${styles.btn} ${styles.smallBtn}`} onClick={() => cloud.disconnect()} disabled={cloud.isBusy}>
            ⏏ 切断
          </button>
        </div>
      </div>

      <div className={styles.saveSection}>
        <div className={styles.label}>現在の内容を Drive に保存（このブラウザにも同じ名前で保存されます）</div>
        <div className={styles.inputRow}>
          <input
            className={styles.input}
            type="text"
            placeholder="プロジェクト名"
            value={uploadName}
            onChange={e => setUploadName(e.target.value)}
            disabled={cloud.isBusy}
          />
          <div className={styles.saveButtons}>
            <button className={styles.btn} onClick={handleUploadCurrent} disabled={cloud.isBusy}>
              ☁️ アップロード
            </button>
          </div>
        </div>
      </div>

      <div className={styles.projectsSection}>
        <div className={styles.projectsHeader}>
          <div className={styles.projectsHeaderTitle}>「スライドエディタ」フォルダのファイル</div>
        </div>
        {cloud.files.length === 0 ? (
          <div className={styles.emptyState}>
            Drive にまだファイルはありません。<br />
            「このブラウザ」タブの「☁️ アップロード」か、上の入力欄からアップロードできます。
          </div>
        ) : (
          <div className={styles.projectsList}>
            {cloud.files.map(file => {
              const localName = linkedLocalName(file)
              return (
                <div key={file.id} className={styles.projectRow}>
                  <div className={styles.projectInfo}>
                    <div className={styles.projectName}>{file.name}</div>
                    <div className={styles.projectMeta}>
                      更新: {formatDateTime(file.modifiedTime)}
                      {file.size !== undefined && ` / ${formatFileSize(file.size)}`}
                      {localName && (
                        <span className={styles.linkBadge}> ← このブラウザの「{localName}」とリンク</span>
                      )}
                    </div>
                  </div>
                  <div className={styles.projectActions}>
                    <button className={`${styles.btn} ${styles.smallBtn}`} onClick={() => handleOpen(file)} disabled={cloud.isBusy}>
                      📂 開く
                    </button>
                    <button
                      className={`${styles.btn} ${styles.smallBtn} ${styles.dangerBtn}`}
                      onClick={() => cloud.deleteFile(file)}
                      disabled={cloud.isBusy}
                    >
                      🗑️ Drive から削除
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className={styles.cloudFootnote}>
        同期されるのはスライドの本文と画像です。スライドサイズ・デザインテンプレートなどの設定は端末ごとの設定が使われます。
        Drive 上のファイルはこのエディタで開くためのもので、ブラウザで直接開いてもスタイルは適用されません。
      </div>
    </div>
  )
}
