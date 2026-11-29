import type { Metadata } from 'next'
import styles from '../legal.module.css'

export const metadata: Metadata = {
  title: 'プライバシーポリシー | スライドエディタ',
  description: 'スライドエディタが扱うデータと、Google Drive 連携・AI 生成で送受信する情報について',
}

const SITE_URL = 'https://s-editor.donut-service.com'

export default function PrivacyPage() {
  return (
    <main className={styles.page}>
      <article className={styles.card}>
        <h1>プライバシーポリシー</h1>
        <p className={styles.meta}>制定日: 2026 年 11 月 25 日 ／ 運営者: ドーナツサービス</p>

        <p>
          スライドエディタ（{SITE_URL}、以下「本アプリ」）は、ブラウザ上だけで動作する HTML スライドの編集ツールです。
          本ポリシーは、本アプリがどのような情報を扱い、どこに保存・送信するかを説明します。
        </p>

        <h2>1. 基本方針（ブラウザ内で完結）</h2>
        <ul>
          <li>本アプリにはアプリケーションサーバーやデータベースがありません。編集中のスライド、保存したプロジェクト、挿入した画像、各種設定は、すべてお使いのブラウザの保存領域（localStorage）にだけ保存されます。</li>
          <li>運営者がこれらのデータにアクセスすることはありません。ブラウザの保存領域を消去すると、データは失われます。</li>
          <li>アクセス解析ツール、広告、トラッキング目的の Cookie は使用していません。</li>
          <li>グラフ・数式・コードブロックの描画に使うライブラリは本アプリと同じサイトから配信しており、外部の CDN には接続しません。</li>
        </ul>

        <h2>2. Google Drive 連携（任意機能）</h2>
        <p>
          「プロジェクト管理」の「☁️ Google Drive」タブで Google アカウントを接続した場合にだけ、Google のサービスに接続します。接続しなければ Google には一切通信しません。
        </p>
        <ul>
          <li><strong>要求する権限</strong>: <code>https://www.googleapis.com/auth/drive.file</code> のみ。本アプリが作成したファイルだけを参照・編集・作成・削除でき、お使いの Google Drive 内の他のファイルには一切アクセスできません。</li>
          <li><strong>取得する情報</strong>: 接続中のアカウントのメールアドレス・表示名・アカウント識別子。接続中の表示と、ローカルのプロジェクトと Drive 上のファイルの対応付けのためにブラウザ内でのみ使用し、運営者には送信されません。</li>
          <li><strong>送受信する内容</strong>: アップロード時はスライドの HTML（挿入した画像を含む）をお使いの Google Drive の「スライドエディタ」フォルダに保存し、読み込み時はそのファイルをダウンロードします。保存先はご自身の Google Drive であり、運営者はアクセスできません。</li>
          <li><strong>アクセストークン</strong>: Google から発行されるアクセストークンはブラウザのメモリにだけ保持し、ディスクには保存しません。「切断」またはタブを閉じると破棄されます。</li>
          <li><strong>権限の取り消し</strong>: Google アカウントの「セキュリティ」→「サードパーティ製のアプリとサービス」から、いつでも本アプリのアクセス権を削除できます。削除しても Drive 上のファイルは残ります。</li>
          <li>本アプリによる Google API から取得した情報の使用は、<a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener noreferrer">Google API サービスのユーザーデータに関するポリシー</a>（限定的な使用の要件を含む）に準拠します。</li>
        </ul>

        <h2>3. AI によるスライド生成（任意機能）</h2>
        <ul>
          <li>「AI 生成」を実行した場合にだけ、入力したテーマ・内容・章立てが、運営者が管理する生成用 API（AWS 上）を経由して AI モデルに送信され、スライドの HTML が生成されます。</li>
          <li>送信した内容はスライド生成のためにのみ使用し、運営者がそれ以外の目的で利用することはありません。</li>
          <li>個人情報や機密情報は入力しないでください。生成結果はブラウザ内でのみ保持されます。</li>
        </ul>

        <h2>4. 書き出し機能</h2>
        <p>PDF 出力・PowerPoint 出力・HTML のコピー・表示用 HTML の書き出しは、すべてブラウザ内で処理され、外部に送信されません。</p>

        <h2>5. ポリシーの変更</h2>
        <p>本ポリシーを変更する場合は、本ページで公開します。重要な変更がある場合は、アプリ内でもお知らせします。</p>

        <h2>6. お問い合わせ</h2>
        <p>
          本ポリシーに関するお問い合わせは、運営者サイト
          <a href="https://donut-service.com/" target="_blank" rel="noopener noreferrer">ドーナツサービス</a>
          のお問い合わせ窓口からお願いします。
        </p>

        <nav className={styles.nav}>
          <a href="/">← スライドエディタに戻る</a>
          <a href="/terms/">利用規約</a>
        </nav>
      </article>
    </main>
  )
}
