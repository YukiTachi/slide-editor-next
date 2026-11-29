// 表示用の自己完結 HTML の書き出し: DOM に依存しない純粋関数（Node で検証できる）
// 設計の詳細は docs/VIEWABLE_HTML_EXPORT_PLAN.md を参照

/** 書き出したファイルの目印（<meta name="generator"> の content）。エディタへの誤読み込みの検出に使う（2.7） */
export const VIEWABLE_GENERATOR = 'slide-editor-viewable-export'

// ---------------------------------------------------------------------------
// CSP（2.11 / 2.14）
// ---------------------------------------------------------------------------

/**
 * CSP の nonce を生成する。
 * nonce は「実行してよいスクリプト」を見分ける唯一の識別子なので、暗号学的に予測困難な方法で作る（128 ビット）。
 * Math.random() や時刻・連番は使わない。値は 1 回の書き出しで使い捨てにする。
 */
export function generateScriptNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

/**
 * 描画用の CSP。アプリが注入したスクリプト（nonce 付き）と、アプリ自身の /vendor/ の CSS・フォント、
 * 文書内に埋め込んだ画像・スタイルだけを許可し、それ以外の読み込みと実行をすべて止める。
 * vendorBaseURL は末尾スラッシュ付きの絶対 URL（lib/vendorAssets.ts の getVendorBaseURL()）
 */
export function buildRenderCsp(nonce: string, vendorBaseURL: string): string {
  return [
    `default-src 'none'`,
    `script-src 'nonce-${nonce}' 'strict-dynamic'`, // strict-dynamic: Prism の autoloader が言語定義を動的に読み込む
    `style-src 'unsafe-inline' ${vendorBaseURL}`,
    `font-src ${vendorBaseURL} data:`,
    `img-src data:`,
    `media-src data:`,
    `base-uri 'none'`,
    `form-action 'none'`,
  ].join('; ')
}

/** 出力用の CSP。スクリプトは一切許可せず、文書内に埋め込んだ画像・フォント・スタイルだけを許可する */
export function buildOutputCsp(): string {
  return [
    `default-src 'none'`,
    `img-src data:`,
    `style-src 'unsafe-inline'`,
    `font-src data:`,
    `media-src data:`,
    `base-uri 'none'`,
    `form-action 'none'`,
  ].join('; ')
}

/** CSP を <meta http-equiv> のタグ文字列にする（文字列の一番前に連結する用） */
export function buildCspMetaTag(csp: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${csp.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`
}

// ---------------------------------------------------------------------------
// 文書の先頭の分類（2.17）
// ---------------------------------------------------------------------------

export type DocumentStart =
  | { kind: 'doctype'; doctype: string } // 空白と厳密なコメントの後に DOCTYPE がある
  | { kind: 'none' } // DOCTYPE なし（開始タグ・文字・文字列の終わりが先に来る。後ろに DOCTYPE があっても無視される）
  | { kind: 'ambiguous' } // 解釈できない（書き出しを中止する）

// HTML の空白（タブ・改行・改ページ・復帰・スペース）。JS の \s は BOM なども含むので使わない
const HTML_WS = '[\\t\\n\\f\\r ]'
// 厳密な形のコメント: <!-- の直後が > でも -> でもなく、本文に -- を含まず、--> で終わる。
// この形であれば、HTML パーサーも必ず同じ範囲を 1 つのコメントとして扱う（<!-->、<!--->、--!> による早期終了が起きない）
const STRICT_COMMENT = '<!--(?!>|->)(?:(?!--)[\\s\\S])*-->'
const LEADING_IGNORABLE = new RegExp(`^(?:${HTML_WS}|${STRICT_COMMENT})*`)

/**
 * 文書の先頭を分類する。描画モード（DOCTYPE）を復元するためだけに使い、安全性の判断には使わない
 * （CSP は常に文字列の一番前に連結するため、分類を誤っても CSP より前に内容が来ることはない）。
 */
export function classifyDocumentStart(html: string): DocumentStart {
  const skipped = LEADING_IGNORABLE.exec(html)
  const rest = html.slice(skipped ? skipped[0].length : 0)

  const doctype = /^<!DOCTYPE[^>]*>/i.exec(rest)
  if (doctype) return { kind: 'doctype', doctype: doctype[0] }

  // 文字列の終わり、開始タグ（< + 英字）、< 以外の文字（BOM を含む）: この時点で互換モードが確定する
  if (rest === '' || /^<[A-Za-z]/.test(rest) || !rest.startsWith('<')) return { kind: 'none' }

  // 厳密な形でないコメント、<?…?>、</…>、<![…、> のない <!DOCTYPE など
  return { kind: 'ambiguous' }
}

// ---------------------------------------------------------------------------
// フォントの埋め込み（2.3）
// ---------------------------------------------------------------------------

export interface FontFaceKey {
  family: string
  weight: string
  style: string
}

export interface CssFontFace extends FontFaceKey {
  /** @font-face ブロック全体（css 中の文字列そのまま） */
  block: string
  /** woff2 の URL（css に書かれたまま。なければ null） */
  woff2Url: string | null
}

function normalizeFamily(family: string): string {
  return family.trim().replace(/^["']|["']$/g, '').toLowerCase()
}

function normalizeWeight(weight: string): string {
  const w = weight.trim().toLowerCase()
  if (w === 'normal' || w === '') return '400'
  if (w === 'bold') return '700'
  return w
}

function normalizeStyle(style: string): string {
  const s = style.trim().toLowerCase()
  return s === '' ? 'normal' : s
}

function sameFace(a: FontFaceKey, b: FontFaceKey): boolean {
  return (
    normalizeFamily(a.family) === normalizeFamily(b.family) &&
    normalizeWeight(a.weight) === normalizeWeight(b.weight) &&
    normalizeStyle(a.style) === normalizeStyle(b.style)
  )
}

/** CSS 中の @font-face を列挙する */
export function listFontFaces(css: string): CssFontFace[] {
  const blocks = css.match(/@font-face\s*\{[^}]*\}/g) || []
  return blocks.map((block) => {
    const descriptor = (name: string): string => {
      const m = new RegExp(`(?:^|[;{\\s])${name}\\s*:\\s*([^;}]+)`, 'i').exec(block)
      return m ? m[1].trim() : ''
    }
    const woff2 = /url\(\s*(["']?)([^"')]+\.woff2)\1\s*\)/i.exec(block)
    return {
      block,
      family: descriptor('font-family'),
      weight: descriptor('font-weight'),
      style: descriptor('font-style'),
      woff2Url: woff2 ? woff2[2] : null,
    }
  })
}

/**
 * 実際に使われた書体の @font-face だけを woff2 の data URI に置き換え、それ以外の @font-face を削除する。
 * usedFaces: 描画で読み込まれた書体（document.fonts の status === 'loaded'）
 * fontData: woff2Url（css に書かれたまま）→ base64
 * 使われているのにデータがない書体の @font-face は削除する（外部参照を残さない）。
 */
export function embedUsedFonts(css: string, usedFaces: FontFaceKey[], fontData: Record<string, string>): string {
  let result = css
  for (const face of listFontFaces(css)) {
    const used = usedFaces.some((u) => sameFace(u, face))
    const data = face.woff2Url ? fontData[face.woff2Url] : undefined
    if (used && data) {
      const embedded = face.block.replace(/src\s*:[^;}]*/i, `src:url(data:font/woff2;base64,${data}) format("woff2")`)
      result = result.replace(face.block, embedded)
    } else {
      result = result.replace(face.block, '')
    }
  }
  return result
}

/** usedFaces のうち、css の @font-face に対応するもの（埋め込みのためにデータを取得する対象） */
export function selectUsedFontFaces(css: string, usedFaces: FontFaceKey[]): CssFontFace[] {
  return listFontFaces(css).filter((face) => face.woff2Url !== null && usedFaces.some((u) => sameFace(u, face)))
}

// ---------------------------------------------------------------------------
// 外部参照の検出（2.12）
// ---------------------------------------------------------------------------

/** CSS の文字列から参照 URL を取り出す: url(…)、@import "…"、image-set(…) 内の文字列 */
export function extractCssUrls(cssText: string): string[] {
  const urls: string[] = []
  // コメントを除く（コメント内の url() を数えない）
  const css = cssText.replace(/\/\*[\s\S]*?\*\//g, '')

  // url(…): 引用符あり・なし
  const urlPattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s][^)]*?))\s*\)/gi
  let m: RegExpExecArray | null
  while ((m = urlPattern.exec(css)) !== null) {
    urls.push((m[1] ?? m[2] ?? m[3] ?? '').trim())
  }

  // @import "…" / @import '…'（url() 形式は上で拾う）
  const importPattern = /@import\s+(?:"([^"]*)"|'([^']*)')/gi
  while ((m = importPattern.exec(css)) !== null) {
    urls.push((m[1] ?? m[2] ?? '').trim())
  }

  // image-set("a.png" 1x, 'b.png' 2x) の裸の文字列（url() 形式は上で拾う）
  const imageSetPattern = /image-set\(([^()]*(?:\([^()]*\)[^()]*)*)\)/gi
  while ((m = imageSetPattern.exec(css)) !== null) {
    const inner = m[1].replace(/url\([^)]*\)/gi, '')
    const stringPattern = /"([^"]*)"|'([^']*)'/g
    let s: RegExpExecArray | null
    while ((s = stringPattern.exec(inner)) !== null) {
      urls.push((s[1] ?? s[2] ?? '').trim())
    }
  }

  return urls.filter((u) => u !== '')
}

/**
 * srcset の値から各候補の URL を取り出す（HTML 仕様の解析手順に沿う）。
 * 単純なカンマ区切りでは分割しない: data: URL は中にカンマを含むため、カンマで切ると候補が割れて誤検出になる。
 * 手順: 空白とカンマを読み飛ばす → 次の空白までを URL とする → URL の末尾がカンマならそれを区切りとして取り除く
 *       → そうでなければ次のカンマまでを記述子（2x / 640w）として読み飛ばす
 */
export function parseSrcset(value: string): string[] {
  const urls: string[] = []
  const isWs = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\f' || ch === '\r'
  let i = 0
  const n = value.length

  while (i < n) {
    // 空白とカンマを読み飛ばす
    while (i < n && (isWs(value[i]) || value[i] === ',')) i++
    if (i >= n) break

    // 次の空白までが URL
    const start = i
    while (i < n && !isWs(value[i])) i++
    let url = value.slice(start, i)

    if (url.endsWith(',')) {
      // 末尾のカンマは区切り（記述子なしの候補）
      url = url.replace(/,+$/, '')
    } else {
      // 記述子を次のカンマまで読み飛ばす（括弧内のカンマは区切りにしない）
      let depth = 0
      while (i < n) {
        const ch = value[i]
        if (ch === '(') depth++
        else if (ch === ')') depth = Math.max(0, depth - 1)
        else if (ch === ',' && depth === 0) break
        i++
      }
    }

    if (url !== '') urls.push(url)
  }

  return urls
}

export type ReferenceKind = 'external' | 'unresolvable'

/**
 * 参照 URL を分類する。
 * - external: http(s):// と // で始まる URL（CSP で読み込みを止める）
 * - unresolvable: 相対パスと blob: URL（書き出したファイルからは解決できない）
 * - null: 対象外（data:、#…（文書内参照）、about:、空）
 */
export function classifyReference(url: string): ReferenceKind | null {
  const u = url.trim()
  if (u === '') return null
  if (u.startsWith('#')) return null
  if (/^data:/i.test(u)) return null
  if (/^about:/i.test(u)) return null
  if (/^https?:\/\//i.test(u) || u.startsWith('//')) return 'external'
  if (/^blob:/i.test(u)) return 'unresolvable'
  // そのほかのスキーム（ftp:、file:、javascript: など）も、書き出したファイルでは読み込めない
  return 'unresolvable'
}

// ---------------------------------------------------------------------------
// 目印・ファイル名・サイズ（2.7 / 2.8 / 2.13）
// ---------------------------------------------------------------------------

/** 表示用に書き出した HTML かどうか（<meta name="generator"> の目印で判定） */
export function isViewableExport(html: string): boolean {
  const metas = html.match(/<meta\b[^>]*>/gi) || []
  return metas.some((tag) => {
    const name = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
    if (!name || !content) return false
    const nameValue = (name[1] ?? name[2] ?? name[3] ?? '').toLowerCase()
    const contentValue = content[1] ?? content[2] ?? content[3] ?? ''
    return nameValue === 'generator' && contentValue === VIEWABLE_GENERATOR
  })
}

/** 既定ファイル名: `スライド_YYYY-MM-DD.html`（PDF / PowerPoint と同じ命名） */
export function getViewableFileName(date: Date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `スライド_${y}-${m}-${d}.html`
}

/** サイズの表示用文字列: 1MB 未満は KB、以上は小数 1 桁の MB */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))}KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}
