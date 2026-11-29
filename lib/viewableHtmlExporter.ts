// 表示用の自己完結 HTML の書き出し
// 描画済みの DOM を静的な HTML（スクリプトなし・外部通信なし）に変換して 1 ファイルで保存する。
// 設計の詳細は docs/VIEWABLE_HTML_EXPORT_PLAN.md を参照
import { processHTMLForPreviewAsync } from './htmlProcessor'
import { extractSlides } from './slideReorder'
import { getVendorBaseURL } from './vendorAssets'
import { renderOffscreen, removeIframe, pollUntil } from './offscreenRender'
import {
  VIEWABLE_GENERATOR,
  buildCspMetaTag,
  buildOutputCsp,
  buildRenderCsp,
  classifyDocumentStart,
  classifyReference,
  embedUsedFonts,
  extractCssUrls,
  formatFileSize,
  generateScriptNonce,
  getViewableFileName,
  parseSrcset,
  selectUsedFontFaces,
  type DocumentStart,
  type FontFaceKey,
} from './viewableHtmlTransforms'
import type { SlideSizeConfig, CSSDesignTemplate } from '@/types'

export interface ViewableExportOptions {
  fileName?: string                    // 既定: `スライド_YYYY-MM-DD.html`
  timeoutMs?: number                   // レンダリング待機全体の上限（PDF 出力と同じ既定値）
  onStatus?: (message: string) => void // ステータスバー連携
}

export interface ViewableExportResult {
  fileName: string
  slideCount: number
  bytes: number
  sizeLabel: string
  /** 完了後にユーザーへ伝える注意（外部参照、実行しなかったスクリプト、描画待ちのタイムアウトなど）。なければ空 */
  warnings: string[]
}

/** ユーザーにそのまま見せるメッセージを持つエラー（書き出しの中止など） */
export class ViewableExportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ViewableExportError'
  }
}

const DEFAULT_TIMEOUT_MS = 15000
const CHART_PIXEL_RATIO = 2            // グラフは 2 倍解像度で画像化する（2.2）
const PRISM_TOKEN_GRACE_MS = 2000      // 言語定義の遅延ロードによるハイライト完了を待つ上限
const VIEWPORT_SIDE_MARGIN_PX = 40     // 画面用 CSS の左右の余白（20px × 2）
const WARNING_URL_LIMIT = 5            // 警告に示す URL の件数（種類ごと）

// 多重起動防止フラグ
let isExporting = false

/**
 * スライドを、ブラウザでそのまま開ける 1 つの HTML ファイルとして書き出す。
 * 書き出しの処理中も、書き出したファイルを開いたときも、スライド内のスクリプトを実行せず、外部へ通信しない。
 */
export async function exportViewableHTML(
  htmlContent: string,
  sizeConfig: SlideSizeConfig,
  template?: CSSDesignTemplate,
  options?: ViewableExportOptions
): Promise<ViewableExportResult | null> {
  if (isExporting) return null

  const trimmedContent = htmlContent.trim()
  if (!trimmedContent) return null

  // 先頭を解釈できない入力は、プレビューと同じ描画モードを決められないので中止する（2.17）。
  // isExporting を立てる前に行い、中止してもフラグが残らないようにする
  const start = classifyDocumentStart(trimmedContent)
  if (start.kind === 'ambiguous') {
    throw new ViewableExportError(
      'HTML の先頭（DOCTYPE より前）に解釈できない記述があるため、書き出しを中止しました。先頭を <!DOCTYPE html> から始めてください。'
    )
  }

  isExporting = true
  const onStatus = options?.onStatus
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let iframe: HTMLIFrameElement | null = null

  try {
    onStatus?.('表示用HTMLを準備中…')

    const nonce = generateScriptNonce()
    const vendorBase = getVendorBaseURL()

    // プレビューと同一のパイプライン（文字列の置換のみで、DOM への解析は行わない）
    const processedHTML = await processHTMLForPreviewAsync(trimmedContent, sizeConfig, template, {
      disableAnimation: true,
      chartPixelRatio: CHART_PIXEL_RATIO,
      scriptNonce: nonce,
    })

    const prepared = prepareForIsolatedRender(processedHTML, nonce, vendorBase, start)

    // 描画中に CSP が実際に止めた URL を集める（外部参照の検出漏れを補う。2.12）
    const blockedURIs = new Set<string>()
    const slideCount = extractSlides(trimmedContent).length
    const rendered = await renderOffscreen(prepared.html, sizeConfig, Math.max(1, slideCount), timeoutMs, {
      onDocumentOpen: (doc) => {
        doc.addEventListener('securitypolicyviolation', (event) => {
          const uri = (event as SecurityPolicyViolationEvent).blockedURI
          if (uri && classifyReference(uri) === 'external') blockedURIs.add(uri)
        })
      },
    })
    iframe = rendered.iframe

    const doc = iframe.contentDocument
    if (!doc) {
      throw new Error('書き出し用iframeの初期化に失敗しました')
    }

    await waitForPrismTokens(doc)

    const staticized = await staticizeDocument(doc, vendorBase)
    const references = collectExternalReferences(doc)
    mergeBlockedURIs(references, blockedURIs)

    const html = serializeDocument(doc)
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
    const fileName = options?.fileName ?? getViewableFileName()
    downloadBlob(blob, fileName)

    return {
      fileName,
      slideCount,
      bytes: blob.size,
      sizeLabel: formatFileSize(blob.size),
      warnings: buildWarnings({
        external: references.external,
        unresolvable: references.unresolvable,
        removedScripts: prepared.removedScriptCount,
        failedCharts: staticized.failedChartCount,
        timedOut: rendered.timedOut,
      }),
    }
  } finally {
    if (iframe) removeIframe(iframe)
    isExporting = false
  }
}

// ---------------------------------------------------------------------------
// 描画前の隔離（2.11 / 2.14 / 2.15 / 2.17）
// ---------------------------------------------------------------------------

export interface PreparedHTML {
  html: string
  /** 実行せずに取り除いた、スライド内の <script> の数 */
  removedScriptCount: number
}

/**
 * 処理済み HTML を、スライド内のスクリプトを実行せず外部へ通信しない形にして返す。
 * 手順: CSP を文字列の一番前に連結 → DOMParser で解析 → DOCTYPE を復元 → スクリプトと通信を起こす要素を除去 → 直列化
 */
export function prepareForIsolatedRender(
  processedHTML: string,
  nonce: string,
  vendorBaseURL: string,
  start: DocumentStart
): PreparedHTML {
  if (start.kind === 'ambiguous') {
    throw new ViewableExportError('HTML の先頭を解釈できないため、書き出しを中止しました。')
  }

  // CSP は位置を選ばず、常に文字列の一番前に連結する。どのパーサーも CSP より前の内容を見ない
  const cspTag = buildCspMetaTag(buildRenderCsp(nonce, vendorBaseURL))
  const doc = new DOMParser().parseFromString(cspTag + processedHTML, 'text/html')

  // CSP が <head> の最初の要素であること、入力の DOCTYPE が（CSP より後ろなので）無視されたことを確認する
  if (!isCspMeta(doc.head?.firstElementChild ?? null) || doc.doctype !== null) {
    throw new ViewableExportError('書き出しの準備に失敗しました（CSP を文書の先頭に配置できませんでした）。')
  }

  // 入力の先頭にあった DOCTYPE を復元する（描画モードをプレビューと同じにする。2.16 / 2.17）
  if (start.kind === 'doctype') {
    // DOCTYPE の文字列（<!DOCTYPE から最初の > まで）だけを解析して、名前と識別子を取り出す
    const parsed = new DOMParser().parseFromString(start.doctype, 'text/html').doctype
    if (parsed) {
      const doctype = doc.implementation.createDocumentType(parsed.name, parsed.publicId, parsed.systemId)
      doc.insertBefore(doctype, doc.documentElement)
    }
  }

  // アプリが注入したもの（nonce 一致）以外の <script> を取り除く。
  // グラフ設定の JSON（実行されないデータ）は描画に必要なので残す
  let removedScriptCount = 0
  doc.querySelectorAll('script').forEach((script) => {
    const isInjected = script.getAttribute('nonce') === nonce
    const isChartConfig =
      (script.getAttribute('type') || '').trim().toLowerCase() === 'application/json' &&
      script.classList.contains('chart-config')
    if (!isInjected && !isChartConfig) {
      script.remove()
      removedScriptCount++
    }
  })

  // CSP では止まらない通信・遷移を起こす要素を取り除く（2.14）
  doc.querySelectorAll('link').forEach((link) => {
    const tokens = (link.getAttribute('rel') || '').toLowerCase().split(/[\t\n\f\r ]+/).filter(Boolean)
    if (tokens.includes('stylesheet') && !tokens.includes('alternate')) {
      // rel="stylesheet prefetch" のような複合値は、先読みの指定だけを落とす
      link.setAttribute('rel', 'stylesheet')
      link.removeAttribute('as')
    } else {
      link.remove()
    }
  })
  doc.querySelectorAll('meta[http-equiv]').forEach((meta) => {
    if ((meta.getAttribute('http-equiv') || '').trim().toLowerCase() === 'refresh') meta.remove()
  })

  if (!isCspMeta(doc.head?.firstElementChild ?? null)) {
    throw new ViewableExportError('書き出しの準備に失敗しました（CSP を文書の先頭に配置できませんでした）。')
  }

  return { html: serializeDocument(doc), removedScriptCount }
}

function isCspMeta(element: Element | null): element is HTMLMetaElement {
  return (
    element !== null &&
    element.tagName.toLowerCase() === 'meta' &&
    (element.getAttribute('http-equiv') || '').toLowerCase() === 'content-security-policy'
  )
}

/** DOCTYPE を元のまま保って直列化する（なければ付けない。2.16） */
export function serializeDocument(doc: Document): string {
  const doctype = doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) + '\n' : ''
  return doctype + doc.documentElement.outerHTML
}

// ---------------------------------------------------------------------------
// 静的化（2.1〜2.7）
// ---------------------------------------------------------------------------

/** 言語定義の遅延ロードで後から付くハイライトを、短い上限つきで待つ */
async function waitForPrismTokens(doc: Document): Promise<void> {
  const codeBlocks = Array.from(doc.querySelectorAll('.slide-code-block-container code')).filter((code) => {
    const language = Array.from(code.classList).find((name) => name.startsWith('language-'))
    return language !== undefined && language !== 'language-none' && language !== 'language-plaintext'
  })
  if (codeBlocks.length === 0) return
  await pollUntil(
    () => codeBlocks.every((code) => code.querySelector('.token') !== null),
    Date.now() + PRISM_TOKEN_GRACE_MS
  )
}

interface StaticizeResult {
  failedChartCount: number
}

/** 描画済みの文書を、スクリプトも外部ファイルも要らない静的な文書に書き換える */
async function staticizeDocument(doc: Document, vendorBaseURL: string): Promise<StaticizeResult> {
  // 1) <canvas> → <img>（PNG の data URI）
  let failedChartCount = 0
  doc.querySelectorAll('canvas').forEach((canvas) => {
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    let dataURL = ''
    if (canvas.width > 0 && canvas.height > 0) {
      try {
        dataURL = canvas.toDataURL('image/png')
      } catch {
        dataURL = ''
      }
    }
    if (!dataURL || dataURL === 'data:,') {
      failedChartCount++
      canvas.remove()
      return
    }
    const img = doc.createElement('img')
    img.src = dataURL
    img.alt = getChartTitle(canvas)
    img.className = 'slide-chart-image'
    img.width = width
    img.height = height
    img.style.cssText = canvas.style.cssText
    img.style.width = `${width}px`
    img.style.height = `${height}px`
    canvas.replaceWith(img)
  })

  // 2) アプリが注入した <link rel="stylesheet">（/vendor/…）→ <style>。KaTeX は使われたフォントだけ埋め込む
  const usedFaces = getLoadedFontFaces(doc)
  const vendorLinks = Array.from(doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')).filter((link) =>
    link.href.startsWith(vendorBaseURL)
  )
  for (const link of vendorLinks) {
    const cssURL = link.href
    // htmlProcessor はスライド CSS 中のクラス名にも反応して、数式・コードのないデッキにも KaTeX / Prism を注入する。
    // 描画結果にその要素がなければ、CSS は埋め込まない
    if (!isVendorCssNeeded(doc, cssURL.slice(vendorBaseURL.length))) {
      link.remove()
      continue
    }
    let css = await fetchText(cssURL)
    const faces = selectUsedFontFaces(css, usedFaces)
    const fontData: Record<string, string> = {}
    for (const face of faces) {
      if (face.woff2Url) {
        fontData[face.woff2Url] = await fetchBase64(new URL(face.woff2Url, cssURL).href)
      }
    }
    css = embedUsedFonts(css, usedFaces, fontData)
    const style = doc.createElement('style')
    style.setAttribute('data-viewable-vendor', cssURL.slice(vendorBaseURL.length))
    style.textContent = css
    link.replaceWith(style)
  }

  // 3) 残っている <script>（アプリが注入したものとグラフ設定）をすべて削除
  doc.querySelectorAll('script').forEach((script) => script.remove())

  // 4) 描画用の CSP を出力用の CSP に置き換える（必ず <head> の最初の要素）
  const cspMeta = doc.head.firstElementChild
  if (!isCspMeta(cspMeta)) {
    throw new ViewableExportError('書き出しに失敗しました（CSP の位置を確認できませんでした）。')
  }
  cspMeta.setAttribute('content', buildOutputCsp())

  // 5) 目印（CSP の直後）と viewport（スライド幅 + 左右の余白の固定幅。スマホで横幅に収める）
  const marker = doc.createElement('meta')
  marker.setAttribute('name', 'generator')
  marker.setAttribute('content', VIEWABLE_GENERATOR)
  const comment = doc.createComment(
    ' このファイルは表示用です。編集はスライドエディタの元データで行ってください。 '
  )
  cspMeta.after(marker, comment)

  const slide = doc.querySelector('.slide')
  if (slide) {
    const viewportWidth = Math.ceil(slide.getBoundingClientRect().width) + VIEWPORT_SIDE_MARGIN_PX
    let viewport = doc.querySelector('meta[name="viewport" i]')
    if (!viewport) {
      viewport = doc.createElement('meta')
      viewport.setAttribute('name', 'viewport')
      comment.after(viewport)
    }
    // minimum-scale: モバイルブラウザの既定の最小倍率は 0.25 で、16:9（1920px）のスライドは幅 390px の画面に収まらない。
    // 下限を 0.1 に下げて、幅の広いスライドも画面幅まで縮小できるようにする
    viewport.setAttribute('content', `width=${viewportWidth}, minimum-scale=0.1`)
  }

  return { failedChartCount }
}

/** vendor の CSS（/vendor/ からの相対パス）が、描画結果の表示に必要かどうか */
function isVendorCssNeeded(doc: Document, vendorPath: string): boolean {
  if (vendorPath.startsWith('katex@')) return doc.querySelector('.katex') !== null
  if (vendorPath.startsWith('prismjs@')) return doc.querySelector('.slide-code-block-container') !== null
  return true
}

function getChartTitle(canvas: HTMLCanvasElement): string {
  const config = canvas.closest('.slide-chart-container')?.querySelector('.chart-config')
  if (config) {
    try {
      const parsed = JSON.parse(config.textContent || '{}')
      const title = parsed?.options?.plugins?.title?.text ?? parsed?.title
      if (typeof title === 'string' && title.trim() !== '') return title
    } catch {
      // 設定が壊れていても代替テキストは既定値で続行する
    }
  }
  return 'グラフ'
}

/** 描画で実際に読み込まれた書体（document.fonts の status === 'loaded'） */
function getLoadedFontFaces(doc: Document): FontFaceKey[] {
  const faces: FontFaceKey[] = []
  doc.fonts.forEach((face) => {
    if (face.status === 'loaded') {
      faces.push({ family: face.family, weight: face.weight, style: face.style })
    }
  })
  return faces
}

// /vendor/ の取得は親ページ側の fetch（同一オリジン）で行う。iframe の CSP の影響を受けず、外部への通信にもならない
async function fetchText(url: string): Promise<string> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`ライブラリの読み込みに失敗しました: ${url}`)
  return response.text()
}

async function fetchBase64(url: string): Promise<string> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`フォントの読み込みに失敗しました: ${url}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

// ---------------------------------------------------------------------------
// 外部参照の走査（2.12）
// ---------------------------------------------------------------------------

export interface ExternalReferences {
  /** http(s):// と // で始まる URL（CSP で読み込みを止めている） */
  external: string[]
  /** 相対パスと blob: URL（書き出したファイルからは解決できない） */
  unresolvable: string[]
}

// 表示に必要なリソースを読み込む属性。<a href> と <form action> は対象外
const URL_ATTRIBUTES: Array<[selector: string, attribute: string]> = [
  ['img[src]', 'src'],
  ['source[src]', 'src'],
  ['video[src]', 'src'],
  ['video[poster]', 'poster'],
  ['audio[src]', 'src'],
  ['track[src]', 'src'],
  ['iframe[src]', 'src'],
  ['embed[src]', 'src'],
  ['object[data]', 'data'],
  ['input[type="image" i][src]', 'src'],
  ['link[href]', 'href'],
  ['body[background], table[background], thead[background], tbody[background], tfoot[background], tr[background], td[background], th[background]', 'background'],
]

const SRCSET_SELECTOR = 'img[srcset], source[srcset]'

/** 静的化が済んだ文書を走査し、書き出したファイルでは表示されない参照を集める */
export function collectExternalReferences(doc: Document): ExternalReferences {
  const external = new Set<string>()
  const unresolvable = new Set<string>()
  const add = (url: string | null | undefined) => {
    if (!url) return
    const kind = classifyReference(url)
    if (kind === 'external') external.add(url.trim())
    else if (kind === 'unresolvable') unresolvable.add(url.trim())
  }

  for (const [selector, attribute] of URL_ATTRIBUTES) {
    doc.querySelectorAll(selector).forEach((el) => add(el.getAttribute(attribute)))
  }
  doc.querySelectorAll(SRCSET_SELECTOR).forEach((el) => {
    parseSrcset(el.getAttribute('srcset') || '').forEach(add)
  })
  // SVG の <image> / <use>: href と xlink:href
  doc.querySelectorAll('svg image, svg use').forEach((el) => {
    add(el.getAttribute('href'))
    add(el.getAttributeNS('http://www.w3.org/1999/xlink', 'href'))
  })
  // CSS: <style> の中身と style 属性
  doc.querySelectorAll('style').forEach((style) => extractCssUrls(style.textContent || '').forEach(add))
  doc.querySelectorAll('[style]').forEach((el) => extractCssUrls(el.getAttribute('style') || '').forEach(add))

  return { external: Array.from(external), unresolvable: Array.from(unresolvable) }
}

/**
 * 描画中に CSP が実際に止めた URL のうち、走査で拾えていないものを「外部の参照」に足す（検出漏れの補完）。
 * - アプリ自身のオリジンの URL は足さない（相対パスが解決されたもので、「解決できない参照」として走査済み）
 * - 走査済みの URL と同じもの、またはその先頭部分（ブラウザがオリジンだけに切り詰めて報告したもの）は足さない
 */
function mergeBlockedURIs(references: ExternalReferences, blockedURIs: Iterable<string>): void {
  const known = references.external.map((url) => {
    try {
      return new URL(url, document.baseURI).href
    } catch {
      return url
    }
  })
  for (const uri of blockedURIs) {
    if (uri.startsWith(window.location.origin)) continue
    if (known.some((url) => url === uri || url.startsWith(uri))) continue
    references.external.push(uri)
    known.push(uri)
  }
}

// ---------------------------------------------------------------------------
// 警告・ダウンロード
// ---------------------------------------------------------------------------

function buildWarnings(info: {
  external: string[]
  unresolvable: string[]
  removedScripts: number
  failedCharts: number
  timedOut: boolean
}): string[] {
  const warnings: string[] = []
  const list = (urls: string[]) => {
    const shown = urls.slice(0, WARNING_URL_LIMIT).map((url) => `  ・${url.length > 100 ? url.slice(0, 100) + '…' : url}`)
    if (urls.length > WARNING_URL_LIMIT) shown.push(`  …ほか${urls.length - WARNING_URL_LIMIT}件`)
    return shown.join('\n')
  }

  if (info.external.length > 0) {
    warnings.push(
      `外部の参照 ${info.external.length} 件は、書き出したファイルでは表示されません（書き出したファイルは外部と通信しません）。\n` +
        `表示させたい画像は、画像管理に取り込んでから挿入してください。\n${list(info.external)}`
    )
  }
  if (info.unresolvable.length > 0) {
    warnings.push(
      `解決できない参照 ${info.unresolvable.length} 件は、書き出したファイルでは表示されません。\n${list(info.unresolvable)}`
    )
  }
  if (info.removedScripts > 0) {
    warnings.push(`スライド内のスクリプト ${info.removedScripts} 個は、実行せずに書き出しました（表示用ファイルにスクリプトは含まれません）。`)
  }
  if (info.failedCharts > 0) {
    warnings.push(`グラフ ${info.failedCharts} 個を描画できなかったため、書き出したファイルには含まれていません。`)
  }
  if (info.timedOut) {
    warnings.push('描画の待機が時間切れになりました。一部のグラフ・数式・コードが描画されていない可能性があります。')
  }
  return warnings
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // クリック直後に解放するとダウンロードが始まらないブラウザがあるため、少し待ってから解放する
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}
