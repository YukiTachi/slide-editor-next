// 実寸のオフスクリーン iframe への描画と、描画完了の待機
// PDF 出力（lib/pdfExporter.ts）と表示用 HTML の書き出し（lib/viewableHtmlExporter.ts）で共有する。
// 待機ロジックは PDF 出力のものをそのまま移動した（docs/PDF_EXPORT_PLAN.md、docs/VIEWABLE_HTML_EXPORT_PLAN.md 3 章）
import type { SlideSizeConfig } from '@/types'

const POLL_INTERVAL_MS = 50

export interface OffscreenRenderOptions {
  /** doc.open() の直後、HTML を書き込む前に呼ばれる（document.open() はリスナーを消すため、リスナーの登録はここで行う） */
  onDocumentOpen?: (doc: Document) => void
}

export interface OffscreenRenderResult {
  iframe: HTMLIFrameElement
  /** 待機が deadline に達して打ち切られた（一部の描画が間に合っていない可能性がある） */
  timedOut: boolean
}

/**
 * 処理済み HTML を実寸のオフスクリーン iframe に書き込み、描画完了まで待つ。
 * 失敗時は iframe を破棄してから例外を投げる。成功時の iframe の破棄は呼び出し側が行う。
 */
export async function renderOffscreen(
  processedHTML: string,
  sizeConfig: SlideSizeConfig,
  slideCount: number,
  timeoutMs: number,
  options?: OffscreenRenderOptions
): Promise<OffscreenRenderResult> {
  // Chart.jsは responsive: true のため、0×0のコンテナではcanvasが空のまま印刷される。
  // 実寸のままオフスクリーンに置く。display:none も印刷内容が空になるため不可。
  const iframe = document.createElement('iframe')
  iframe.style.position = 'fixed'
  iframe.style.left = '-10000px'
  iframe.style.top = '0'
  iframe.style.width = sizeConfig.width // px換算せずCSS値をそのまま使う
  // 初期高さは「枚数 ×（スライド高さ + 画面用margin 20px×2）」の概算。
  // write中に走るChart.js初期化がクリップされないための保険で、load後にscrollHeight実測で上書きする
  iframe.style.height = `calc(${Math.max(1, slideCount)} * (${sizeConfig.height} + 40px))`
  iframe.style.border = '0'
  iframe.setAttribute('aria-hidden', 'true')
  document.body.appendChild(iframe)

  try {
    const doc = iframe.contentDocument
    if (!doc) {
      throw new Error('オフスクリーンiframeのdocumentを取得できませんでした')
    }
    doc.open()
    options?.onDocumentOpen?.(doc)
    doc.write(processedHTML)
    doc.close()

    const deadline = Date.now() + timeoutMs
    await waitForDocumentReady(iframe, deadline)

    const renderedDoc = iframe.contentDocument
    if (!renderedDoc || !iframe.contentWindow) {
      throw new Error('オフスクリーンiframeの初期化に失敗しました')
    }

    // 画面用CSSの .slide { margin: 20px auto } が乗るため、全スライドの実高さを測って
    // iframeの高さを設定し直す。足りないと下方のスライドがクリップされcanvasが潰れる。
    iframe.style.height = `${renderedDoc.documentElement.scrollHeight}px`

    await waitForRenderComplete(iframe, deadline)

    return { iframe, timedOut: Date.now() >= deadline }
  } catch (error) {
    removeIframe(iframe)
    throw error
  }
}

export function removeIframe(iframe: HTMLIFrameElement): void {
  if (iframe.parentNode) {
    iframe.parentNode.removeChild(iframe)
  }
}

/**
 * document.write後のパース・同期スクリプト完了（readyState === 'complete'）を待つ。
 * about:blankのloadは二重発火し得るため、イベントではなくreadyStateのポーリングで判定する。
 */
async function waitForDocumentReady(iframe: HTMLIFrameElement, deadline: number): Promise<void> {
  await pollUntil(() => iframe.contentDocument?.readyState === 'complete', deadline)
}

/**
 * リッチ要素のレンダリング完了を待つ（共有deadline方式）。
 * 各waitはdeadline到達で打ち切って続行する（ライブラリ読込失敗（配置ミス等）でも他要素の出力を止めない）。
 * 前提: waitForDocumentReady() 済みのiframeを受け取る。
 */
async function waitForRenderComplete(iframe: HTMLIFrameElement, deadline: number): Promise<void> {
  const doc = iframe.contentDocument
  const win = doc?.defaultView // ★ Chart.js等はiframe内に読み込まれるため、待機対象はiframe側のwindow
  if (!doc || !win) return

  await waitForImages(doc, deadline)
  await waitForCharts(win, doc, deadline)
  await waitForKaTeX(win, doc, deadline)
  await waitForPrism(win, doc, deadline)
  // KaTeXのwebfontは描画後に読み込みが始まるため、fonts.readyはリッチ要素の後に待つ
  await race(doc.fonts.ready.then(() => undefined), deadline)
  // 描画反映の保険
  await delay(300)
}

async function waitForImages(doc: Document, deadline: number): Promise<void> {
  const images = Array.from(doc.querySelectorAll('img'))
  const pending = images.filter((img) => !img.complete)
  if (pending.length === 0) return

  await race(
    Promise.all(
      pending.map(
        (img) =>
          new Promise<void>((resolve) => {
            img.addEventListener('load', () => resolve(), { once: true })
            img.addEventListener('error', () => resolve(), { once: true }) // エラーでも続行
          })
      )
    ).then(() => undefined),
    deadline
  )
}

async function waitForCharts(win: Window, doc: Document, deadline: number): Promise<void> {
  const canvases = Array.from(doc.querySelectorAll<HTMLCanvasElement>('.slide-chart-container canvas'))
  if (canvases.length === 0) return

  await pollUntil(() => {
    const chartGlobal = (win as any).Chart
    if (chartGlobal && typeof chartGlobal.getChart === 'function') {
      if (canvases.every((canvas) => chartGlobal.getChart(canvas) !== undefined)) return true
    }
    // グラフ初期化スクリプトはパース時に同期実行されるため、文書読込が完了していれば
    // 以後インスタンスは増えない（ライブラリ読込失敗や設定JSON不正のcanvas）。deadlineまで待たずに打ち切る
    return doc.readyState === 'complete'
  }, deadline)
}

async function waitForKaTeX(win: Window, doc: Document, deadline: number): Promise<void> {
  // data-latexが空の要素はレンダラーがスキップするため待機対象にしない
  const equations = Array.from(
    doc.querySelectorAll('.slide-equation-inline[data-latex], .slide-equation-block[data-latex]')
  ).filter((el) => (el.getAttribute('data-latex') || '').trim() !== '')
  if (equations.length === 0) return

  // レンダリング成功（.katex）またはエラー表示（.slide-equation-error）まで待つ
  await pollUntil(() => {
    if (equations.every((el) => el.querySelector('.katex, .slide-equation-error') !== null)) return true
    // 文書読込完了後もKaTeX本体が存在しなければライブラリ読込失敗（配置ミス等）であり、以後描画されない
    return doc.readyState === 'complete' && !(win as any).katex
  }, deadline)
}

async function waitForPrism(win: Window, doc: Document, deadline: number): Promise<void> {
  const codeBlocks = doc.querySelectorAll('.slide-code-block-container code')
  if (codeBlocks.length === 0) return

  // .token 子要素は plaintext 指定や autoloader の言語遅延ロードで現れないことがあるため待たない。
  // Prism本体の読み込みと初期ハイライト（DOMContentLoaded + 100ms後）の分だけ短い猶予を取る。
  const grace = Math.min(deadline, Date.now() + 3000)
  await pollUntil(() => Boolean((win as any).Prism), grace)
  await delay(Math.min(300, remaining(deadline)))
}

// --- 待機ユーティリティ ---

function remaining(deadline: number): number {
  return Math.max(0, deadline - Date.now())
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** deadline到達で打ち切るpromise race（打ち切り時もresolveして続行する） */
function race(promise: Promise<void>, deadline: number): Promise<void> {
  return Promise.race([promise, delay(remaining(deadline))])
}

/** 条件成立までポーリングする。deadline到達で打ち切りfalseを返す */
export async function pollUntil(condition: () => boolean, deadline: number): Promise<boolean> {
  while (!condition()) {
    if (Date.now() >= deadline) return false
    await delay(Math.min(POLL_INTERVAL_MS, remaining(deadline)))
  }
  return true
}
