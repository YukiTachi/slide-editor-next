'use client'

import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import styles from './ProjectManagerModal.module.css'
import {
  getProjects,
  saveProject,
  loadProjectContent,
  deleteProject,
  ProjectSaveError,
  type ProjectMeta
} from '@/lib/projectStorage'
import { saveVersion, getVersionCount } from '@/lib/versionStorage'
import VersionHistoryModal from '@/components/VersionHistory/VersionHistoryModal'
import CloudStorageTab from './CloudStorageTab'
import { useCloudStorage } from '@/hooks/useCloudStorage'

type ProjectManagerTab = 'local' | 'cloud'

function formatDateTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

interface ProjectManagerModalProps {
  isOpen: boolean
  onClose: () => void
  htmlContent: string
  setHtmlContent: (content: string) => void
  onStatusUpdate?: (message: string) => void
}

export default function ProjectManagerModal({
  isOpen,
  onClose,
  htmlContent,
  setHtmlContent,
  onStatusUpdate
}: ProjectManagerModalProps) {
  const [mounted, setMounted] = useState(false)
  const [projects, setProjects] = useState<ProjectMeta[]>([])
  const [projectName, setProjectName] = useState('')
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null)
  const [isVersionHistoryOpen, setIsVersionHistoryOpen] = useState(false)
  const [versionHistoryProjectId, setVersionHistoryProjectId] = useState<string | null>(null)
  const [versionHistoryProjectName, setVersionHistoryProjectName] = useState<string>('')
  const [activeTab, setActiveTab] = useState<ProjectManagerTab>('local')

  const refreshProjects = useCallback(() => {
    setProjects(getProjects())
  }, [])

  // Google Drive 連携（docs/CLOUD_STORAGE_PLAN.md）。モーダルを閉じてもフックの状態（pendingLinks 等）は残る
  const cloud = useCloudStorage({ onStatusUpdate, onProjectsChanged: refreshProjects })

  useEffect(() => {
    setMounted(true)
    return () => setMounted(false)
  }, [])

  // クラウドタブを開いたときだけ GIS を読み込み、前回のアカウントがあれば非対話で再接続を試みる
  useEffect(() => {
    if (isOpen && activeTab === 'cloud') {
      cloud.tryReconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, activeTab])

  useEffect(() => {
    if (isOpen) {
      setActiveTab('local')
      refreshProjects()
      if (!projectName) {
        // デフォルトのプロジェクト名候補
        const now = new Date()
        const defaultName = `新しいスライド ${now.toLocaleString()}`
        setProjectName(defaultName)
      }
    }
  }, [isOpen])

  const handleSaveNew = () => {
    const trimmed = projectName.trim()
    if (!trimmed) {
      alert('プロジェクト名を入力してください')
      return
    }
    if (!htmlContent.trim()) {
      if (!confirm('エディタが空のようです。この状態で保存しますか？')) {
        return
      }
    }
    let project: ProjectMeta
    try {
      project = saveProject(htmlContent, trimmed)
    } catch (e) {
      alert(e instanceof ProjectSaveError ? e.message : 'プロジェクトの保存に失敗しました')
      return
    }
    setSelectedProjectId(project.id)
    refreshProjects()
    if (onStatusUpdate) {
      onStatusUpdate(`プロジェクト「${project.name}」を保存しました`)
      setTimeout(() => onStatusUpdate(''), 2000)
    }
  }

  const handleOverwrite = (project: ProjectMeta) => {
    if (!htmlContent.trim()) {
      if (!confirm(`エディタが空のようです。「${project.name}」を空の内容で上書きしますか？`)) {
        return
      }
    } else {
      if (!confirm(`プロジェクト「${project.name}」を現在の内容で上書き保存しますか？`)) {
        return
      }
    }
    try {
      saveProject(htmlContent, project.name, project.id)
    } catch (e) {
      alert(e instanceof ProjectSaveError ? e.message : 'プロジェクトの保存に失敗しました')
      return
    }
    setSelectedProjectId(project.id)
    refreshProjects()
    if (onStatusUpdate) {
      onStatusUpdate(`プロジェクト「${project.name}」を上書き保存しました`)
      setTimeout(() => onStatusUpdate(''), 2000)
    }
  }

  const handleSaveVersion = (projectId?: string) => {
    const targetProjectId = projectId || selectedProjectId
    if (!targetProjectId) {
      alert('プロジェクトが選択されていません')
      return
    }
    const project = projects.find(p => p.id === targetProjectId)
    if (!project) {
      alert('プロジェクトが見つかりません')
      return
    }
    
    const description = prompt('バージョンの説明を入力してください（任意）:')
    if (description === null) {
      return // キャンセルされた場合
    }
    
    try {
      saveVersion(targetProjectId, htmlContent, description || undefined)
      if (onStatusUpdate) {
        onStatusUpdate(`プロジェクト「${project.name}」のバージョンを保存しました`)
        setTimeout(() => onStatusUpdate(''), 2000)
      }
    } catch (e) {
      console.error('バージョン保存エラー:', e)
      alert('バージョンの保存に失敗しました')
    }
  }

  const handleOpenVersionHistory = (project: ProjectMeta) => {
    setVersionHistoryProjectId(project.id)
    setVersionHistoryProjectName(project.name)
    setIsVersionHistoryOpen(true)
  }

  const handleLoad = (project: ProjectMeta) => {
    const content = loadProjectContent(project.id)
    if (content == null) {
      alert('プロジェクトの内容を読み込めませんでした')
      return
    }
    if (htmlContent.trim() && !confirm(`現在のエディタ内容は失われます。\n「${project.name}」を読み込みますか？`)) {
      return
    }
    setHtmlContent(content)
    setSelectedProjectId(project.id)
    if (onStatusUpdate) {
      onStatusUpdate(`プロジェクト「${project.name}」を読み込みました`)
      setTimeout(() => onStatusUpdate(''), 2000)
    }
    onClose()
  }

  const handleDelete = (project: ProjectMeta) => {
    const driveNote = project.cloud || cloud.pendingLinks.has(project.id) ? '\n（Google Drive 上のファイルは残ります）' : ''
    if (!confirm(`プロジェクト「${project.name}」を削除しますか？\n（元に戻せません）${driveNote}`)) {
      return
    }
    deleteProject(project.id)
    refreshProjects()
    if (onStatusUpdate) {
      onStatusUpdate(`プロジェクト「${project.name}」を削除しました`)
      setTimeout(() => onStatusUpdate(''), 2000)
    }
  }

  const handleUploadToCloud = async (project: ProjectMeta) => {
    if (cloud.status !== 'connected') {
      setActiveTab('cloud')
      if (onStatusUpdate) {
        onStatusUpdate('Google Drive に接続してからアップロードしてください')
        setTimeout(() => onStatusUpdate(''), 3000)
      }
      return
    }
    await cloud.uploadProject(project)
    refreshProjects()
  }

  const handleCloudOpened = (project: ProjectMeta, content: string) => {
    setHtmlContent(content)
    setSelectedProjectId(project.id)
    refreshProjects()
    onClose()
  }

  /** ローカル行のリンク表示（docs/CLOUD_STORAGE_PLAN.md 2.6 / 2.11 の 3 パターン + リンク未保存） */
  const renderCloudBadge = (project: ProjectMeta) => {
    const pending = cloud.pendingLinks.get(project.id)
    if (pending) {
      const canRetry = cloud.canRetryLink(project.id)
      return (
        <span className={styles.warnBadge}>
          {' '}⚠️ Drive リンク未保存
          {!canRetry && `（${pending.accountEmail} で接続し直してください）`}
        </span>
      )
    }
    if (!project.cloud) return null
    const link = project.cloud
    if (cloud.user && cloud.user.id === link.accountId) {
      return <span className={styles.linkBadge}> ☁️ Drive 同期: {formatDateTime(link.syncedAt)}</span>
    }
    if (cloud.user) {
      return <span className={styles.linkBadge}> ☁️ 別アカウント（{link.accountEmail}）の Drive にリンク</span>
    }
    return <span className={styles.linkBadge}> ☁️ Drive 同期: {formatDateTime(link.syncedAt)}（{link.accountEmail}）</span>
  }

  if (!isOpen || !mounted) return null
  if (typeof document === 'undefined' || !document.body) return null

  const modal = (
    <div className={styles.overlay} onClick={onClose}>
      <div className={styles.modal} onClick={e => e.stopPropagation()}>
        <div className={styles.header}>
          <h3>📁 プロジェクトファイルの管理</h3>
          <button className={styles.closeBtn} onClick={onClose}>
            ✕
          </button>
        </div>

        <div className={styles.tabs}>
          <button
            className={`${styles.tab} ${activeTab === 'local' ? styles.tabActive : ''}`}
            onClick={() => setActiveTab('local')}
          >
            このブラウザ
          </button>
          <button
            className={`${styles.tab} ${activeTab === 'cloud' ? styles.tabActive : ''}`}
            onClick={() => setActiveTab('cloud')}
          >
            ☁️ Google Drive
          </button>
        </div>

        {/* クラウドのエラーはどちらのタブからでも見えるようにタブ直下に出す（ローカル行の「☁️ アップロード」失敗時にタブは切り替わらないため） */}
        {cloud.error && <div className={styles.cloudErrorBar}>{cloud.error}</div>}

        {activeTab === 'cloud' ? (
          <div className={styles.content}>
            <CloudStorageTab
              cloud={cloud}
              projects={projects}
              htmlContent={htmlContent}
              defaultName={projectName}
              onOpened={handleCloudOpened}
            />
          </div>
        ) : (
        <div className={styles.content}>
          <div className={styles.saveSection}>
            <div className={styles.label}>現在の内容をプロジェクトとして保存</div>
            <div className={styles.inputRow}>
              <input
                className={styles.input}
                type="text"
                placeholder="プロジェクト名（例: 2025/12 勉強会スライド）"
                value={projectName}
                onChange={e => setProjectName(e.target.value)}
              />
              <div className={styles.saveButtons}>
                <button className={styles.btn} onClick={handleSaveNew}>
                  💾 新規保存
                </button>
                {selectedProjectId && (
                  <button className={styles.btn} onClick={() => handleSaveVersion()}>
                    📌 バージョンを保存
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className={styles.projectsSection}>
            <div className={styles.projectsHeader}>
              <div className={styles.projectsHeaderTitle}>保存済みプロジェクト</div>
            </div>

            {projects.length === 0 ? (
              <div className={styles.emptyState}>
                まだ保存済みのプロジェクトはありません。<br />
                上の「新規保存」からプロジェクトを作成できます。
              </div>
            ) : (
              <div className={styles.projectsList}>
                {projects.map(project => (
                  <div key={project.id} className={styles.projectRow}>
                    <div className={styles.projectInfo}>
                      <div className={styles.projectName}>{project.name}</div>
                      <div className={styles.projectMeta}>
                        最終更新: {new Date(project.updatedAt).toLocaleString()}
                        {renderCloudBadge(project)}
                      </div>
                    </div>
                    <div className={styles.projectActions}>
                      <button
                        className={`${styles.btn} ${styles.smallBtn}`}
                        onClick={() => handleLoad(project)}
                      >
                        📂 開く
                      </button>
                      <button
                        className={`${styles.btn} ${styles.smallBtn}`}
                        onClick={() => handleOverwrite(project)}
                      >
                        💾 上書き
                      </button>
                      <button
                        className={`${styles.btn} ${styles.smallBtn}`}
                        onClick={() => handleSaveVersion(project.id)}
                        title="現在のエディタ内容をこのプロジェクトのバージョンとして保存"
                      >
                        📌 バージョン保存
                      </button>
                      <button
                        className={`${styles.btn} ${styles.smallBtn}`}
                        onClick={() => handleOpenVersionHistory(project)}
                        title={`バージョン数: ${getVersionCount(project.id)}`}
                      >
                        📜 履歴{getVersionCount(project.id) > 0 && ` (${getVersionCount(project.id)})`}
                      </button>
                      <button
                        className={`${styles.btn} ${styles.smallBtn}`}
                        onClick={() => handleUploadToCloud(project)}
                        disabled={cloud.isBusy || cloud.status === 'unconfigured'}
                        title={cloud.status === 'unconfigured' ? 'Google クライアント ID が未設定です' : 'このプロジェクトの保存内容を Google Drive にアップロード'}
                      >
                        ☁️ アップロード
                      </button>
                      {cloud.pendingLinks.has(project.id) && (
                        <button
                          className={`${styles.btn} ${styles.smallBtn}`}
                          onClick={() => { cloud.retryLink(project.id); refreshProjects() }}
                          disabled={!cloud.canRetryLink(project.id)}
                          title={cloud.canRetryLink(project.id)
                            ? 'Drive へのアップロードは済んでいます。リンク情報の保存をやり直します'
                            : `${cloud.pendingLinks.get(project.id)?.accountEmail} で接続し直してください`}
                        >
                          🔁 リンクを再試行
                        </button>
                      )}
                      <button
                        className={`${styles.btn} ${styles.smallBtn} ${styles.dangerBtn}`}
                        onClick={() => handleDelete(project)}
                      >
                        🗑️ 削除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        )}
      </div>
    </div>
  )

  return (
    <>
      {createPortal(modal, document.body)}
      {versionHistoryProjectId && (
        <VersionHistoryModal
          isOpen={isVersionHistoryOpen}
          onClose={() => {
            setIsVersionHistoryOpen(false)
            setVersionHistoryProjectId(null)
            setVersionHistoryProjectName('')
          }}
          projectId={versionHistoryProjectId}
          projectName={versionHistoryProjectName}
          htmlContent={htmlContent}
          setHtmlContent={setHtmlContent}
          onStatusUpdate={onStatusUpdate}
        />
      )}
    </>
  )
}


