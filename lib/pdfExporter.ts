// PDFエクスポート（印刷ダイアログ方式）
// 設計の詳細は docs/PDF_EXPORT_PLAN.md を参照
import { processHTMLForPreviewAsync } from './htmlProcessor'
import { extractSlides, extractSingleSlideHTML } from './slideReorder'
import { getPrintPageCSS } from './slideSizeConfig'
import { renderOffscreen, removeIframe } from './offscreenRender'
import type { SlideSizeConfig, CSSDesignTemplate } from '@/types'

// 出力範囲（docs/PDF_EXPORT_RANGE_PLAN.md）。'current' はカーソル位置のスライド 1 枚だけ
export type PDFExportRange = 'all' | 'current'

export interface PDFExportOptions {
  fileName?: string                    // 既定: `スライド_YYYY-MM-DD`（1 枚出力時は `_pN` 付き。document.titleに設定）
  timeoutMs?: number                   // レンダリング待機全体の上限（共有deadline）
  onStatus?: (message: string) => void // ステータスバー連携
  slideIndex?: number                  // 指定時はそのスライド（0 始まり）だけを出力する。未指定は全スライド
}

const DEFAULT_TIMEOUT_MS = 15000
const CLEANUP_DELAY_MS = 1000      // afterprint後、破棄までの遅延（Safariはダイアログ表示前に発火し得るため）
const CLEANUP_FALLBACK_MS = 60000  // afterprintが来ない環境向けの上限タイマー（通常経路にはしない）

// 多重起動防止フラグ（ボタン連打でiframe/printが多重に走らないようにする）
let isExporting = false

/**
 * スライドを印刷ダイアログ経由でPDF出力する。
 * プレビューと同一のHTML処理パイプライン（processHTMLForPreviewAsync）を通すため、見た目が一致する。
 */
export async function exportToPDF(
  htmlContent: string,
  sizeConfig: SlideSizeConfig,
  template?: CSSDesignTemplate,
  options?: PDFExportOptions
): Promise<void> {
  if (isExporting) return

  let trimmedContent = htmlContent.trim()
  if (!trimmedContent) return

  // 範囲指定: 他のスライドを取り除いた 1 枚分の HTML に差し替える（<head> やスライド外の内容はそのまま）。
  // isExporting を立てる前に行い、範囲外で失敗してもフラグが残らないようにする
  const slideIndex = options?.slideIndex
  let slideLabel = ''
  if (slideIndex !== undefined) {
    const total = extractSlides(trimmedContent).length
    const single = extractSingleSlideHTML(trimmedContent, slideIndex)
    if (single === null) {
      throw new Error(`スライド ${slideIndex + 1} が見つかりません（全 ${total} 枚）`)
    }
    trimmedContent = single
    slideLabel = `（スライド ${slideIndex + 1} / ${total}）`
  }

  isExporting = true
  const onStatus = options?.onStatus
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let iframe: HTMLIFrameElement | null = null
  let restoreTitle: (() => void) | null = null

  try {
    onStatus?.(`PDFを準備中…${slideLabel}`)

    // グラフのフェードインアニメーション中に印刷されると中間状態が写るため無効化する
    let processedHTML = await processHTMLForPreviewAsync(trimmedContent, sizeConfig, template, {
      disableAnimation: true,
    })
    // 印刷CSSはテンプレート由来CSSに依存せず常に独立注入する
    // （カスタムCSSテンプレートにはサイズ上書きしか乗らないため）
    processedHTML = injectPrintCSS(processedHTML, sizeConfig)

    // 実寸のオフスクリーン iframe に書き込み、描画完了まで待つ（待機ロジックは lib/offscreenRender.ts）
    const slideCount = Math.max(1, extractSlides(trimmedContent).length)
    const rendered = await renderOffscreen(processedHTML, sizeConfig, slideCount, timeoutMs)
    iframe = rendered.iframe

    const printDoc = iframe.contentDocument
    const printWindow = iframe.contentWindow
    if (!printDoc || !printWindow) {
      throw new Error('印刷用iframeの初期化に失敗しました')
    }

    // 「PDFに保存」のデフォルトファイル名: Chrome/Edge は iframe の print() でも印刷文書ではなく
    // 最上位（親ページ）の document.title を使う（実機で確認。docs/PDF_EXPORT_RANGE_PLAN.md 2.8）。
    // 印刷中だけ親の title をファイル名に差し替え、後片付けで元に戻す。印刷文書の title も同じ値にしておく
    const fileName = options?.fileName ?? getDefaultFileName(slideIndex)
    printDoc.title = fileName
    const originalTitle = document.title
    document.title = fileName
    restoreTitle = () => { document.title = originalTitle }

    onStatus?.('印刷ダイアログで保存先に「PDFに保存」を選択してください')
    scheduleCleanup(iframe, printWindow, restoreTitle)
    printWindow.focus()
    printWindow.print()
  } catch (error) {
    // 失敗時は即座に後片付けして再実行可能な状態に戻す
    if (iframe) {
      removeIframe(iframe)
    }
    restoreTitle?.()
    isExporting = false
    onStatus?.('')
    throw error
  }
}

/**
 * 後片付けの2段構え:
 * 1. afterprint受信 → 短い遅延後にiframe破棄・フラグ解除（通常経路）
 * 2. afterprintが来ない環境向けの上限タイマー（保険。afterprint経路で解除されたらクリア）
 * ダイアログ表示中の破棄は出力を壊すため、即時破棄はしない。
 */
function scheduleCleanup(iframe: HTMLIFrameElement, printWindow: Window, restoreTitle: () => void): void {
  let done = false
  let delayTimer: ReturnType<typeof setTimeout> | undefined

  const cleanup = () => {
    if (done) return
    done = true
    clearTimeout(fallbackTimer)
    if (delayTimer !== undefined) clearTimeout(delayTimer)
    removeIframe(iframe)
    restoreTitle() // 親ページの title をファイル名から元に戻す
    isExporting = false
  }

  const fallbackTimer = setTimeout(cleanup, CLEANUP_FALLBACK_MS)

  printWindow.addEventListener('afterprint', () => {
    if (delayTimer === undefined) {
      delayTimer = setTimeout(cleanup, CLEANUP_DELAY_MS)
    }
  })
}

/** 既定ファイル名。全スライドは `スライド_YYYY-MM-DD`、1 枚出力は `スライド_YYYY-MM-DD_p3`（1 始まりのスライド番号） */
function getDefaultFileName(slideIndex?: number): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  const suffix = slideIndex !== undefined ? `_p${slideIndex + 1}` : ''
  return `スライド_${y}-${m}-${d}${suffix}`
}

/**
 * 印刷CSSを<style>として注入する。
 * 末尾に<script>が注入されるHTMLでは最後の .slide が :last-child にならないため、
 * 末尾空白ページ対策は :last-of-type で行う。
 */
function injectPrintCSS(htmlContent: string, sizeConfig: SlideSizeConfig): string {
  const printCSS = `
@media print {
  * {
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  body {
    margin: 0 !important;
    padding: 0 !important;
  }
  .slide {
    margin: 0 !important;
    box-shadow: none !important;
    overflow: visible !important;
    break-after: page !important;
    page-break-after: always !important;
    break-inside: avoid !important;
    page-break-inside: avoid !important;
  }
  .slide:last-of-type {
    break-after: auto !important;
    page-break-after: auto !important;
  }
  /* スクロールバーの描画をPDFに写さない（はみ出しコンテンツのクリップ自体はプレビューと同じ挙動を維持） */
  ::-webkit-scrollbar {
    display: none !important;
  }
}
${getPrintPageCSS(sizeConfig)}`
  const styleTag = `<style data-pdf-export-print>${printCSS}</style>`

  if (/<\/head>/i.test(htmlContent)) {
    return htmlContent.replace(/<\/head>/i, `${styleTag}</head>`)
  }
  if (/<\/body>/i.test(htmlContent)) {
    return htmlContent.replace(/<\/body>/i, `${styleTag}</body>`)
  }
  return htmlContent + styleTag
}
