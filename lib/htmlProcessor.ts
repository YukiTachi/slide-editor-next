import { getSlideStylesCSS } from './slideStyles'
import { convertStorageImagesToDataURI } from './imageStorage'
import type { SlideSizeConfig, CSSDesignTemplate } from '@/types'
import { DEFAULT_SLIDE_SIZE_TYPE, getSlideSizeConfig } from './slideSizeConfig'
import { getVendorAssetURLs, VENDOR_ONERROR_ATTR } from './vendorAssets'

// HTML処理のオプション
export interface ProcessHTMLOptions {
  disableAnimation?: boolean // グラフのアニメーションを無効化（PDF出力用: 中間状態の印刷を防ぐ）
  // グラフの描画解像度（Chart.js の devicePixelRatio）。未指定なら画面の DPR に従う。
  // 表示用 HTML の書き出しで、画像化するグラフを 2 倍解像度にするために使う（docs/VIEWABLE_HTML_EXPORT_PLAN.md 2.2）
  chartPixelRatio?: number
  // 注入する <script> に付ける CSP の nonce。未指定なら何も付けない（プレビュー・PDF 出力の出力は不変）。
  // 表示用 HTML の書き出しで、アプリが注入したスクリプトだけを実行させるために使う（同 2.11）
  scriptNonce?: string
}

/** 注入スニペット中の <script> に nonce 属性を付ける。スニペットはアプリが組み立てた文字列だけを渡すこと */
function withScriptNonce(snippet: string, nonce?: string): string {
  if (!nonce) return snippet
  return snippet.replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`)
}

/**
 * HTMLコンテンツをプレビュー用に処理する
 * CSSリンクをインラインスタイルに置き換え、画像をdata URIに変換
 */
export async function processHTMLForPreviewAsync(
  htmlContent: string,
  sizeConfig?: SlideSizeConfig,
  template?: CSSDesignTemplate,
  options?: ProcessHTMLOptions
): Promise<string> {
  let processedContent = htmlContent.trim()

  if (!processedContent) {
    return processedContent
  }

  // sizeConfig が渡されない場合はデフォルトを使用
  const effectiveSizeConfig = sizeConfig || getSlideSizeConfig(DEFAULT_SLIDE_SIZE_TYPE)

  // サイズ設定とテンプレートに基づいてCSSを動的に生成
  const css = getSlideStylesCSS(effectiveSizeConfig, template)

  // <link rel="stylesheet" href="css/slide-styles.css"> を <style> タグに置き換え
  processedContent = processedContent.replace(
    /<link[^>]*rel=["']stylesheet["'][^>]*href=["'][^"']*slide-styles\.css["'][^>]*>/gi,
    `<style>${css}</style>`
  )

  // 既に<style>タグがない場合、head内に追加
  if (!processedContent.includes('<style>')) {
    processedContent = processedContent.replace(
      /<\/head>/i,
      `<style>${css}</style></head>`
    )
  }

  // ローカルストレージの画像をdata URIに変換
  processedContent = convertStorageImagesToDataURI(processedContent)

  // グラフを初期化するスクリプトを追加
  processedContent = addChartInitializationScript(processedContent, options)

  // コードブロックのシンタックスハイライトを追加
  processedContent = addCodeBlockHighlighting(processedContent, options)

  // 数式のレンダリングを追加
  processedContent = addEquationRendering(processedContent, options)

  return processedContent
}

/**
 * HTMLコンテンツをプレビュー用に処理する（同期版、互換性のため）
 * CSSリンクをインラインスタイルに置き換え、画像をdata URIに変換
 */
export function processHTMLForPreview(
  htmlContent: string,
  sizeConfig?: SlideSizeConfig,
  template?: CSSDesignTemplate,
  options?: ProcessHTMLOptions
): string {
  let processedContent = htmlContent.trim()

  if (!processedContent) {
    return processedContent
  }

  // sizeConfig が渡されない場合はデフォルトを使用
  const effectiveSizeConfig = sizeConfig || getSlideSizeConfig(DEFAULT_SLIDE_SIZE_TYPE)

  // サイズ設定とテンプレートに基づいてCSSを動的に生成
  const css = getSlideStylesCSS(effectiveSizeConfig, template)

  // <link rel="stylesheet" href="css/slide-styles.css"> を <style> タグに置き換え
  processedContent = processedContent.replace(
    /<link[^>]*rel=["']stylesheet["'][^>]*href=["'][^"']*slide-styles\.css["'][^>]*>/gi,
    `<style>${css}</style>`
  )

  // 既に<style>タグがない場合、head内に追加
  if (!processedContent.includes('<style>')) {
    processedContent = processedContent.replace(
      /<\/head>/i,
      `<style>${css}</style></head>`
    )
  }

  // ローカルストレージの画像をdata URIに変換
  processedContent = convertStorageImagesToDataURI(processedContent)

  // グラフを初期化するスクリプトを追加
  processedContent = addChartInitializationScript(processedContent, options)

  // コードブロックのシンタックスハイライトを追加
  processedContent = addCodeBlockHighlighting(processedContent, options)

  // 数式のレンダリングを追加
  processedContent = addEquationRendering(processedContent, options)

  return processedContent
}

/**
 * スニペットを閉じbodyタグの直前に挿入する。
 * コンテンツ中のコメント等に "</body>" という文字列が含まれていても壊れないよう、
 * 最初の出現ではなく最後の出現位置に挿入する。
 */
function insertBeforeClosingBody(htmlContent: string, snippet: string): string {
  // 大文字小文字を無視して最後の</body>を探す
  const matches = Array.from(htmlContent.matchAll(/<\/body\s*>/gi))
  const last = matches[matches.length - 1]
  if (!last || last.index === undefined) {
    // </body>がない場合は末尾に追加
    return htmlContent + snippet
  }
  return htmlContent.slice(0, last.index) + snippet + htmlContent.slice(last.index)
}

/**
 * グラフを初期化するスクリプトを追加
 * disableAnimation: PDF出力時にアニメーション中間状態が印刷されるのを防ぐ
 */
function addChartInitializationScript(htmlContent: string, options?: ProcessHTMLOptions): string {
  const disableAnimation = options?.disableAnimation ?? false
  const pixelRatio = options?.chartPixelRatio
  const pixelRatioOption =
    typeof pixelRatio === 'number' && Number.isFinite(pixelRatio) && pixelRatio > 0 ? `devicePixelRatio: ${pixelRatio},` : ''
  // グラフコンテナが存在するかチェック
  if (!htmlContent.includes('slide-chart-container')) {
    return htmlContent
  }

  // Chart.jsのローカル配信スクリプトと初期化スクリプトを追加
  const vendor = getVendorAssetURLs()
  const chartScript = `
    <script src="${vendor.chartJs}" ${VENDOR_ONERROR_ATTR}></script>
    <script>
      (function() {
        // すべてのグラフコンテナを処理
        const chartContainers = document.querySelectorAll('.slide-chart-container');
        chartContainers.forEach(function(container) {
          const canvas = container.querySelector('canvas');
          const configScript = container.querySelector('.chart-config');
          
          if (!canvas || !configScript) return;
          
          try {
            const config = JSON.parse(configScript.textContent || '{}');
            
            // Chart.jsの設定を作成
            const chartConfig = {
              type: config.type,
              data: config.data,
              options: {
                ${disableAnimation ? 'animation: false,' : ''}
                ${pixelRatioOption}
                responsive: config.options?.responsive ?? true,
                maintainAspectRatio: config.options?.maintainAspectRatio ?? false,
                plugins: {
                  legend: {
                    display: config.options?.plugins?.legend?.display ?? true,
                    position: config.options?.plugins?.legend?.position ?? 'top'
                  },
                  title: {
                    display: config.options?.plugins?.title?.display ?? (!!config.title),
                    text: config.options?.plugins?.title?.text ?? config.title
                  }
                },
                scales: config.options?.scales
              }
            };
            
            // グラフを作成
            new Chart(canvas, chartConfig);
          } catch (error) {
            console.error('グラフの初期化に失敗:', error);
          }
        });
      })();
    </script>`

  // </body>（最後の出現）の前にスクリプトを追加
  return insertBeforeClosingBody(htmlContent, withScriptNonce(chartScript, options?.scriptNonce))
}

/**
 * 数式のレンダリング（KaTeX）を追加
 */
function addEquationRendering(htmlContent: string, options?: ProcessHTMLOptions): string {
  // 数式が存在するかチェック
  if (!htmlContent.includes('slide-equation-')) {
    return htmlContent
  }

  // KaTeXのローカル配信スクリプトとスタイル、初期化スクリプトを追加
  const vendor = getVendorAssetURLs()
  const katexScript = `
    <link rel="stylesheet" href="${vendor.katexCss}" ${VENDOR_ONERROR_ATTR} />
    <script src="${vendor.katexJs}" ${VENDOR_ONERROR_ATTR}></script>
    <script>
      (function() {
        function renderEquations() {
          if (window.katex) {
            // インライン数式のレンダリング
            document.querySelectorAll('.slide-equation-inline[data-latex]').forEach(function(el) {
              const latex = el.getAttribute('data-latex');
              if (latex) {
                try {
                  el.innerHTML = window.katex.renderToString(latex, { 
                    throwOnError: false,
                    errorColor: '#cc0000'
                  });
                } catch (error) {
                  el.innerHTML = '<span class="slide-equation-error">エラー: ' + (error.message || 'レンダリングエラー') + '</span>';
                }
              }
            });
            
            // ブロック数式のレンダリング
            document.querySelectorAll('.slide-equation-block[data-latex]').forEach(function(el) {
              const latex = el.getAttribute('data-latex');
              if (latex) {
                try {
                  el.innerHTML = window.katex.renderToString(latex, { 
                    displayMode: true,
                    throwOnError: false,
                    errorColor: '#cc0000'
                  });
                } catch (error) {
                  el.innerHTML = '<div class="slide-equation-error">エラー: ' + (error.message || 'レンダリングエラー') + '</div>';
                }
              }
            });
          }
        }
        
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', renderEquations);
        } else {
          // 既に読み込み済みの場合は即座に実行
          setTimeout(renderEquations, 100);
        }
      })();
    </script>`

  // </body>（最後の出現）の前にスクリプトを追加
  return insertBeforeClosingBody(htmlContent, withScriptNonce(katexScript, options?.scriptNonce))
}

/**
 * コードブロックのシンタックスハイライト（Prism.js）を追加
 */
function addCodeBlockHighlighting(htmlContent: string, options?: ProcessHTMLOptions): string {
  // コードブロックが存在するかチェック
  if (!htmlContent.includes('slide-code-block-container')) {
    return htmlContent
  }

  // Prism.jsのローカル配信スクリプトとスタイル、初期化スクリプトを追加
  const vendor = getVendorAssetURLs()
  const prismScript = `
    <link rel="stylesheet" href="${vendor.prismTheme}" ${VENDOR_ONERROR_ATTR} />
    <script src="${vendor.prismCore}" ${VENDOR_ONERROR_ATTR}></script>
    <script src="${vendor.prismAutoloader}" ${VENDOR_ONERROR_ATTR}></script>
    <script src="${vendor.prismLineNumbersJs}" ${VENDOR_ONERROR_ATTR}></script>
    <link rel="stylesheet" href="${vendor.prismLineNumbersCss}" ${VENDOR_ONERROR_ATTR} />
    <script>
      (function() {
        // Prism.jsの言語定義の遅延ロード先を設定
        // autoloader は自身の <script src> から components/ を自動導出するが、配置を変えた時に黙って壊れないよう明示する
        if (window.Prism) {
          window.Prism.plugins.autoloader.languages_path = '${vendor.prismLanguagesPath}';
        }
        
        // DOMContentLoadedまたは即座に実行
        function highlightCode() {
          if (window.Prism) {
            // すべてのコードブロックをハイライト
            const codeBlocks = document.querySelectorAll('.slide-code-block-container code');
            codeBlocks.forEach(function(codeBlock) {
              window.Prism.highlightElement(codeBlock);
            });
            
            // 行番号を適用
            if (window.Prism.plugins && window.Prism.plugins.lineNumbers) {
              const lineNumberBlocks = document.querySelectorAll('.slide-code-block-container pre.line-numbers');
              lineNumberBlocks.forEach(function(pre) {
                window.Prism.plugins.lineNumbers.resize(pre);
              });
            }
          }
        }
        
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', highlightCode);
        } else {
          // 既に読み込み済みの場合は即座に実行
          setTimeout(highlightCode, 100);
        }
      })();
    </script>`

  // </body>（最後の出現）の前にスクリプトを追加
  return insertBeforeClosingBody(htmlContent, withScriptNonce(prismScript, options?.scriptNonce))
}

