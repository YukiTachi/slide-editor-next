# クラウドストレージ連携（Google Drive）実装計画

Notion タスク: SEN-9 クラウドストレージ連携（Effort: Large / Priority: High。`WELLBEING_EVALUATION.md` 1. ファイル管理機能で重要度 5、Phase 5「共有・配布」の唯一の未着手項目）

## 1. 概要

### 目標

保存済みプロジェクトを **Google Drive に保存・読み込み**できるようにし、別の PC・別のブラウザでも同じスライドを続きから編集できるようにする。
localStorage だけに置かれているスライドのバックアップ先を用意し、「ブラウザのデータを消したら全部消える」不安をなくす（ウェルビーイング評価の「ストレス軽減 5 / ワークライフバランス 5」）。

- 手動操作（ボタン）で Drive にアップロード／Drive から開く。自動同期は今回は入れない（2.4）
- Drive 上のファイルは **エディタに読み戻すためのソース HTML**（エディタ本文そのもの。画像参照だけを data URI にインライン化）にし、別端末のエディタで開いたとき**本文と画像が損失なく復元される**ことを要件にする（往復の無損失）。**表示（スライドサイズ・デザインテンプレート）は読み込み先の端末の設定に従う**。設定は同期しない（2.3）ので、端末間で設定が違えば見た目は違ってよい（2.3）。
  ブラウザで単体表示できること（スタイル・グラフ・数式・コードの描画）は**要件にしない**。テンプレートは `css/slide-styles.css` を参照し、グラフ・数式・コードの描画スクリプトはプレビュー処理が注入するもので、ソースには含まれないため。
  表示用の自己完結 HTML を書き出す機能は別タスク（2.9）
- 認証は Google の OAuth をブラウザから直接行い、**自前サーバーにユーザーのデータもトークンも置かない**（2.1 / 2.2）
- Google Drive 以外（Dropbox / OneDrive 等）は今回は実装しないが、差し替えられる形で `CloudStorageProvider` インターフェースを切る（2.1）

### 背景

- プロジェクト管理（`docs/`に計画書はないが `components/ProjectManager` + `lib/projectStorage.ts`）、自動保存（`hooks/useAutoSave.ts`）、
  バージョン履歴（`lib/versionStorage.ts`）はすべて **localStorage** に保存される。同一ブラウザ・同一オリジン限定で、別端末からは見えない。
- Notion タスクの記述: 「Google Drive等へのスライド保存・読み込み」。
- `WELLBEING_EVALUATION.md` の評価理由: 「デバイス間同期、バックアップ、柔軟な作業環境」。

### 前提（現状のアーキテクチャ）

- **配布形態**: `next.config.js` は `output: 'export'`。GitHub Actions（`.github/workflows/deploy.yml`）で `npm run build` → `out/` を VPS に SCP し、Nginx が静的配信する。
  アプリケーションサーバーはない。ビルド時に埋め込める設定は `NEXT_PUBLIC_*` 環境変数のみ（既存: `NEXT_PUBLIC_LAMBDA_API_URL` / `NEXT_PUBLIC_API_KEY`、`.env.local.example`）。
- **既存のサーバーサイド**: `lambda/generate-slides`（AI 生成）だけ。API キーは全ユーザー共通で、**ユーザーを識別する仕組み（ログイン）はない**。
- **プロジェクトの保存形式**（`lib/projectStorage.ts`）:
  - 一覧: `slideEditor_projects_v1` = `ProjectMeta[]`（`{ id, name, updatedAt }`、`updatedAt` 降順）
  - 本文: `slideEditor_project_<id>` = HTML 文字列
  - `saveProject(html, name, existingId?)` / `loadProjectContent(id)` / `deleteProject(id)`（バージョン履歴 `slideEditor_version_<id>` も消す）
  - 読み込み時のフィルタは `id && name && updatedAt` だけなので、**`ProjectMeta` に任意フィールドを足しても既存データと互換**。
- **画像**: 挿入した画像は `slideEditorImages`（localStorage、全プロジェクト共有）に base64 で保存され、HTML には `src="images/<fileName>"` と書かれる。
  プレビュー・PDF・PowerPoint はパイプラインの先頭で `convertStorageImagesToDataURI()`（`lib/imageStorage.ts`、`lib/htmlProcessor.ts` から呼ばれる）で data URI に戻している。
  つまり **プロジェクトの HTML 単体を別端末に持っていくと画像が欠ける**。メニューの「🔄 Base64変換」（`convertBase64ToExternal`）はその逆変換。
- **モーダル**: `ProjectManagerModal`（`HamburgerMenu` が開く）は「現在の内容を保存」欄と「保存済みプロジェクト」一覧（開く／上書き／バージョン保存／履歴／削除）。
  `onStatusUpdate` でステータスバーに 2 秒メッセージを出す。
- **外部スクリプト**: Chart.js / KaTeX / Prism は `public/vendor/` にローカル配信済み（`docs/CDN_LOCAL_BUNDLE_PLAN.md`）。
  Google の OAuth ライブラリ（Google Identity Services、以下 GIS）は Google が自サイトからの配信のみを認めており、ローカルバンドルできない。
  本件で初めて「ユーザー操作時にだけ読み込む外部スクリプト」が 1 つ増える（2.2）。
- **HTTP ヘッダー**: アプリは CSP / COOP を設定していない（Nginx 側も既定）。GIS のポップアップは `Cross-Origin-Opener-Policy: same-origin` があると動かないため、このままで良い。
- **確認済み（2026-10-28、コンテナから curl）**: `https://accounts.google.com/gsi/client` は 200 で取得でき、`initTokenClient` / `requestAccessToken` / `revoke` を含む。
  `https://www.googleapis.com/upload/drive/v3/files` は `Origin: http://localhost:3000` のプリフライトに `access-control-allow-origin` / `allow-methods: ... PATCH, POST, PUT` /
  `allow-headers: authorization, content-type, ...` を返す（ブラウザから直接叩ける）。

---

## 2. 設計方針

### 2.1 連携先と方式: Google Drive をブラウザから直接（GIS トークン + Drive REST v3 を `fetch`）（採用）

| 案 | 判断 | 理由 |
|---|---|---|
| **A. GIS（`google.accounts.oauth2.initTokenClient`）でアクセストークンを取り、Drive REST v3 を `fetch` で直接呼ぶ（採用）** | ✅ | サーバー不要で静的配信のまま動く。ユーザーのデータは本人の Drive にだけ置かれ、運営側に保存・課金が発生しない。`gapi` クライアントライブラリ（案 E）なしで済み、依存は GIS スクリプト 1 本 |
| B. 自前バックエンド（Lambda + S3、既存の API キー方式） | ❌ | API キーは全ユーザー共通で「誰のファイルか」を区別できない。Cognito 等のログインを足すと Large を超え、ユーザーのスライドを運営側が預かる責任（容量・費用・漏えい）も発生する。「Google Drive 等へ」というタスクの趣旨とも違う |
| C. File System Access API でローカルの同期フォルダ（Google Drive / OneDrive / Dropbox のデスクトップクライアント）に保存 | ❌（将来候補） | 認証不要で実装も小さいが、Chrome / Edge 限定、同期クライアントを入れた PC でしか使えず「別端末のブラウザから開く」が満たせない。要望があれば別タスクで A に併設できる |
| D. Dropbox / OneDrive を先に対応 | ❌ | Notion タスクが Google Drive を例示。方式は A と同型なので、`CloudStorageProvider` インターフェースの実装を足せば後から対応できる |
| E. `gapi.client`（Google API JavaScript クライアント） | ❌ | 外部スクリプトがもう 1 本増え、discovery ドキュメントの読み込みで初期化が遅い。使う API は 6 エンドポイントだけなので `fetch` で足りる |

Provider インターフェース（Google Drive 以外を足せるようにする最小の抽象。今回の実装は `GoogleDriveProvider` のみ）:

```ts
// lib/cloudStorage/types.ts
export type CloudProviderId = 'google-drive'

export interface CloudFileMeta {
  id: string
  name: string            // Drive 上のファイル名（例: 勉強会スライド.html）
  modifiedTime: string    // ISO 8601（Drive 側の最終更新）
  size?: number           // バイト
}

export interface CloudUser {
  id: string              // プロバイダ内で安定した利用者 ID（Google Drive: about.get の user.permissionId。メールアドレスは変わり得るので ID で照合する）
  email: string
  displayName: string
}

export interface CloudStorageProvider {
  readonly id: CloudProviderId
  isConfigured(): boolean                                   // クライアント ID が埋め込まれているか
  connect(opts: { interactive: boolean }): Promise<CloudUser>  // 認可（必要ならポップアップ）
  disconnect(): Promise<void>                               // トークン破棄（revoke）
  listFiles(): Promise<CloudFileMeta[]>
  getFile(fileId: string): Promise<CloudFileMeta>
  uploadFile(args: { fileId?: string; name: string; content: string }): Promise<CloudFileMeta>
  downloadFile(fileId: string): Promise<string>
  trashFile(fileId: string): Promise<void>
}
```

### 2.2 認可スコープは `drive.file`、トークンはメモリにだけ持つ

- スコープは `https://www.googleapis.com/auth/drive.file` の 1 つ。**このアプリが作成（または開いた）ファイルだけ**が見え、ユーザーの他のファイルには一切触れない。
  Google の分類では「非機密（non-sensitive）」スコープで、OAuth 同意画面を「本番」に公開する際の **アプリ審査が不要**（ロゴ表示のためのブランド確認は任意）。
- GIS のトークンモデル（暗黙的フロー）はアクセストークン（約 1 時間）だけを返し、リフレッシュトークンは出ない。**トークンはモジュール変数（メモリ）にだけ保持し、localStorage には書かない**。
  期限切れ（または API の 401）のときは `requestAccessToken({ prompt: '' })` で再取得し、1 回だけリトライする。Google のセッションが生きていればポップアップは一瞬で閉じる。
- localStorage に残すのは `slideEditor_cloudStorage_v1` = `{ provider: 'google-drive', accountHint?: string, folders: { [accountId: string]: string } }` のみ（2.11 の形式に統一）。
  `folders` はアカウント ID（`permissionId`）ごとの「スライドエディタ」フォルダ ID。トークンは含めない。
  `accountHint`（メールアドレス）は再接続時の `hint` に渡してアカウント選択画面を省くための値で、「切断」で削除する。
- 「切断」は `google.accounts.oauth2.revoke(token)` を呼んで同意を取り消し、メモリのトークンとキャッシュを消す。
- GIS スクリプト `https://accounts.google.com/gsi/client` は **クラウドタブを開いたときに初めて** `<script>` を注入する（`loadGisScript()`、1 回だけ）。
  ページ初期表示・プレビュー・PDF 等は Google に一切接続しない。読み込みに失敗した場合（広告ブロッカー・オフライン）はタブ内にメッセージを出し、他の機能には影響させない。
- クライアント ID はビルドに埋め込まれる公開値（ブラウザ OAuth の仕様。秘密鍵ではない）。保護は Google Cloud 側の「承認済みの JavaScript 生成元」で行う。

```ts
// lib/cloudStorage/googleDriveAuth.ts
const SCOPE = 'https://www.googleapis.com/auth/drive.file'
let accessToken: { value: string; expiresAt: number } | null = null   // メモリのみ

export async function loadGisScript(): Promise<void>                     // 1 回だけ注入、失敗は CloudStorageError('gis_load_failed')
export async function requestAccessToken(opts: { interactive: boolean; hint?: string }): Promise<string>
export function getValidToken(): string | null                            // 期限の 60 秒前から null
export async function revokeToken(): Promise<void>
```

`requestAccessToken` は `initTokenClient({ client_id, scope, callback, error_callback })` の `callback`（`access_token` / `expires_in`）で resolve、
`error_callback`（`popup_closed` → `consent_denied`、`popup_failed_to_open` → `popup_blocked`）で reject する。`interactive: false` のときは `prompt: ''`、true のときは `prompt: 'select_account'`（初回のみ同意画面が続く）。

### 2.3 保存形式: Drive の専用フォルダに「エディタ用ソース HTML（画像のみインライン化）」を 1 プロジェクト 1 ファイル

**何を保存するか**は往復（アップロード → 別端末で開く）で**本文と画像が損失なく復元される**ことを最優先に決める。見た目は読み込み先の設定（スライドサイズ・デザインテンプレート）に従い、要件に含めない。エディタの本文は「ソース」であり、見た目はプレビュー時に `processHTMLForPreviewAsync()`（`lib/htmlProcessor.ts`）が
(a) `<link rel="stylesheet" href="css/slide-styles.css">` を現在のスライドサイズ・デザインテンプレートから生成した `<style>` に置換、(b) `images/<name>` を data URI に置換、
(c) グラフ（Chart.js）・数式（KaTeX）・コード（Prism）の `<script>` / `<link>` と初期化スクリプトを `/vendor/…` の絶対 URL で `</body>` 直前に注入、して作る。
このうち **(b) だけが端末に依存する**（画像は `slideEditorImages` という端末ローカルの localStorage にある）。(a)(c) は開いた側のエディタが同じように再生成する。

| 案 | 判断 | 理由 |
|---|---|---|
| **A. ソース HTML を保存し、画像参照（b）だけをインライン化する（採用）** | ✅ | 開いた側で (a)(c) が再生成されるので、往復で本文は変わらず、テンプレート・サイズの変更も反映される。失われるものは「別端末にない画像」だけで、それをインライン化で埋める。保存前の変換は 1 種類で Node で検証できる |
| B. プレビュー処理後の HTML（スタイル・スクリプト注入済み）を保存し、ブラウザで単体表示できるようにする | ❌ | 読み戻すと注入済みの `<style>` と `<script>` がソースに混入し、次のプレビューで二重注入される。`<style>` が既にあると `processHTMLForPreview` はスライド CSS を注入しないため、保存時のテンプレートに固定されサイズ・テンプレート変更が効かなくなる。注入の除去（逆変換）は現状マーカーがなく不安定。`/vendor/…` の絶対 URL はアプリのオリジン依存で、ダウンロードしたファイルからは解決できない（CDN に差し替えるならオフラインで表示できず、Prism の autoloader は言語定義ディレクトリを要求する） |
| C. 表示用 HTML の中にソースを `<script type="text/x-slide-editor-source">` として埋め込み、両方を 1 ファイルに持つ | ❌ | base64 画像が表示用とソースで二重になり、本文サイズが約 2 倍。5MB 上限（2.5）に即達する。読み戻しの抽出も新規の解析が要る |
| D. 表示用 HTML とソースを 2 ファイルで保存 | ❌ | 一覧・リンク・競合判定が 2 ファイル単位になり複雑化。表示用はソースから再生成できるので、必要なら「表示用 HTML を書き出す」機能（2.9）をローカルで提供する方が筋が良い |

A の帰結として、Drive からダウンロードしたファイルをブラウザで直接開いてもスタイルは当たらない（`css/slide-styles.css` が見つからない）。これは要件外とし、README に「Drive 上のファイルはエディタで開くためのもの」と明記する。

| 項目 | 決定 | 理由 |
|---|---|---|
| 置き場所 | マイドライブ直下のフォルダ **「スライドエディタ」**（なければ作成、`appProperties.slideEditor = 'folder'`）。`folderId` は localStorage にキャッシュし、404 なら再検索・再作成 | ユーザーが Drive の UI で見つけられ、Drive 側で共有・バックアップ・版履歴（Drive 標準の「版を管理」）も使える。`drive.file` では `files.list` がアプリ作成分しか返さないため、名前検索でも他人のフォルダを拾わない |
| ファイル | `<プロジェクト名>.html`、`mimeType: text/html`、`appProperties: { slideEditor: 'project' }` | 拡張子と MIME はエディタの HTML コピーと同じ扱い。**ブラウザでの単体表示は要件にしない**（上記 A）。Drive の内蔵プレビューもソース表示になる想定で、README には「エディタで開くためのファイル」と書く |
| 本文 | **エディタ本文（ソース）そのまま**に、`images/<fileName>` 参照だけを `slideEditorImages` の data URI に置換した HTML（`prepareHtmlForCloud()`）。`<link rel="stylesheet" href="css/slide-styles.css">`・スクリプト注入・テンプレート CSS には触れない | 別端末の `slideEditorImages` にないファイル名は欠けるので画像だけ埋める。それ以外は開いた側のエディタが再生成するため、往復で本文が変わらない。画像の見え方はプレビューの (b) と同じ変換なので同じ。スライドサイズ・テンプレート由来の見た目は読み込み先の設定に従う（同期しない） |
| ダウンロード側 | 受け取った HTML をそのままローカルプロジェクトの本文にする（data URI のまま、逆変換なし） | ソースなのでそのままエディタに載せられる。プレビューは (a)(c) をいつもどおり注入し、画像は data URI のまま表示される。ローカル側で軽くしたいときは既存の「🔄 Base64変換」で外部参照に戻せる |
| バージョン履歴（`slideEditor_version_*`） | 同期しない | Drive 自体がファイルの版を 30 日 / 100 版まで保持する（Drive の「版を管理」から復元できる）。アプリ内履歴は端末ローカルのまま |
| 設定類（テーマ・ショートカット・CSS テンプレート等） | 同期しない | 本件の対象はスライド本体。要望があれば別タスク |

`prepareHtmlForCloud()` は `convertStorageImagesToDataURI()` を**画像マップを引数に取る純粋関数**に分けて再利用する（既存の呼び出しは `localStorage` から読む薄いラッパーのまま）。
Node で検証できるようにするための分離で、プレビューの挙動は変えない。

### 2.4 ローカルプロジェクトとの対応付けと同期のルール（手動・最後に書いた方が勝ち・上書き前に競合確認・確認が済むまでローカルに書かない）

Drive 上のファイルは**必ずローカルプロジェクトと対になる**（`ProjectMeta.cloud` にリンク情報を持つ）。「ローカルに保存せず Drive にだけ置く」操作は作らない。

```ts
// lib/cloudStorage/types.ts
export interface ProjectCloudLink {
  provider: CloudProviderId
  fileId: string
  fileName: string
  remoteModifiedTime: string   // 最後に同期した時点の Drive 側 modifiedTime（競合判定用）
  syncedAt: string             // この端末で最後にアップロード／ダウンロードした時刻（表示用）
  accountId: string            // アップロード／ダウンロードしたアカウント（CloudUser.id）。別アカウントで接続中は照合に使う（2.11）
  accountEmail: string         // 表示用（「別アカウント: a@example.com」）
}

// lib/projectStorage.ts
export interface ProjectMeta {
  id: string
  name: string
  updatedAt: string
  cloud?: ProjectCloudLink     // 追加（任意）。既存データはこのフィールドなしで読める
}
export function saveProject(html: string, name: string, existingId?: string, options?: { cloud?: ProjectCloudLink | null }): ProjectMeta
  // options.cloud を渡すと本文とリンクを一覧の 1 回の書き込みで保存する（「開く」の確定で使う。2.10）。省略時は既存の cloud を引き継ぐ
export function updateProjectCloudLink(id: string, link: ProjectCloudLink | null): void   // アップロード後のリンク更新用（一覧だけを書く）
export function findProjectByCloudFile(provider: CloudProviderId, fileId: string): ProjectMeta | null
```

操作ごとの流れ（`lib/cloudStorage/projectCloudSync.ts` に集約。モーダルは呼ぶだけ）:

| 操作 | 流れ |
|---|---|
| **☁️ アップロード**（ローカル一覧の各行） | **まず 2.11 のアカウント照合**（リンク済みで `cloud.accountId !== user.id` なら確認のうえ未リンク扱いにする）。未リンク → 一覧（全ページ、2.4 末尾）に同名ファイルがあれば「同名のファイルが Drive にあります。別ファイルとして作成しますか？」を確認 → `uploadFile({ name: toCloudFileName(project.name), content })` で新規作成し `cloud` をセット。<br>リンク済み → `getFile(fileId)` で現在の `modifiedTime` を取り、`isRemoteNewer(link, remote)` なら「Drive 上のファイルは <日時> に別の端末で更新されています。上書きしますか？」を確認。**確認ダイアログを出した場合は、OK の直後にもう一度 `getFile()` し直し**、さらに進んでいればもう一度確認する（ダイアログが開いている間に別端末が書く余地を潰す）→ `uploadFile({ fileId, ... })`。404 **または `trashed: true`**（Drive の UI で「削除」したファイルはゴミ箱に入るだけで `files.get` は 200 を返す。`fields` に `trashed` を含め、`getFileMeta()` が `not_found` に倒す）なら「Drive 上に見つかりません（削除された可能性）。新しいファイルとしてアップロードしますか？」→ 新規作成して再リンク |
| **☁️ 現在の内容を Drive に保存**（タブ上部） | まず `saveProject(html, name)` でローカルに新規保存し、**保存が成功したことを確認してから**（2.10: 失敗は例外）そのプロジェクトを上の「未リンク → 新規作成」に通す。ローカル保存に失敗したらアラートを出して Drive には送らない（ローカルとの対を保証） |
| **📂 開く**（Drive 一覧の各行） | **2 段階**。(1) 準備 `prepareCloudOpen()`: `downloadFile(fileId)` で本文を**メモリに保持**し、`findProjectByCloudFile()` で上書き対象のローカルプロジェクトを特定する。この段階では localStorage に一切書かない。<br>(2) 確認 → 確定 `commitCloudOpen()`: モーダルが 1 つの確認ダイアログを出す。文面は状況に応じて組み立てる: 「現在のエディタ内容は失われます。」（エディタが空でないとき）＋「このブラウザの「<ローカル名>」の保存内容も Drive の内容で置き換えます。」（リンク済みローカルがあるとき）＋「「<ローカル名>」には最終同期（<syncedAt>）より後にこのブラウザで保存した変更があります。」（`local.updatedAt > local.cloud.syncedAt` のとき）＋「「<ファイル名>」を読み込みますか？」。キャンセルなら**何も変更しない**（ローカル本文・リンク・エディタすべてそのまま）。OK なら `saveProject(content, name, existingId?, { cloud: link })` を **1 回**呼び、本文とリンクをまとめて保存する（リンクを別に書く段階を作らない）→ 成功したら `setHtmlContent` → モーダルを閉じる。失敗（2.10）したら `saveProject()` 内で本文も一覧も巻き戻されているので、アラートを出すだけでエディタもローカルも変わらない |
| **🗑️ Drive から削除**（Drive 一覧の各行） | 確認 → `trashFile(fileId)`（ゴミ箱へ。Drive 側で 30 日間復元可）→ リンクしていたローカルプロジェクトの `cloud` を外す。ローカル本文は残す |
| **ローカルの削除**（既存） | 変更なし（Drive 上のファイルには触れない）。リンク済みのときだけ確認文に「（Drive 上のファイルは残ります）」を足す |

- アップロードするのは**ローカルに保存済みの本文**（`loadProjectContent(id)`）。エディタの未保存内容を黙って送らない。
  「現在の内容を Drive に保存」だけがエディタ本文を使い、その場でローカル保存もする。
- 自動同期（保存のたびにアップロード、起動時にダウンロード）は**今回は入れない**。トークン期限（1 時間）でサイレントに失敗する、別端末の変更を黙って上書きする、という事故が起きやすく、
  手動で「どちらが新しいか」を確認するルールの方が安全。将来は「上書き保存時にリンク済みなら同時にアップロード」のオプトインから始める（2.9）。
- 競合判定は `remote.modifiedTime > link.remoteModifiedTime`（ISO 文字列の比較。Drive はミリ秒付き UTC を返す）。「どちらが正しいか」はユーザーに委ね、3 方向マージはしない。
- **同時編集の残存リスク（仕様として明記）**: Drive API v3 の files リソースには ETag がなく、`If-Match` による条件付き更新（「確認した `modifiedTime` のままなら更新する」）は提供されていない（v2 にはあった）。
  そのため「`getFile()` で確認 → `uploadFile()`」の 2 リクエストの間に別端末が書き込むと、その変更を確認なしで上書きする。対策は次の 3 つで、完全な防止ではない。

  | 案 | 判断 | 理由 |
  |---|---|---|
  | **A. 確認と送信を連続させて窓を最小化し、確認ダイアログを挟んだときは OK 後に再確認する。残るリスクは README と本書に明記し、復元手段として Drive の「版を管理」（30 日 / 100 版）を案内する（採用）** | ✅ | 窓は連続する 2 リクエストの往復（数百 ms）だけになる。上書きしても Drive 側に前の版が残り、ユーザーが戻せる |
  | B. アップロード後に `revisions.list` を呼び、直前の版の `modifiedTime` が確認した値より新しければ「別端末の更新を上書きした可能性」を警告する | ⏸ 将来候補 | 事後検知はできるが防止ではなく、1 回のアップロードに 1 リクエスト増える。短時間に連続した更新が常に別の版として残るかはこちらで保証できないため、まず A で様子を見る |
  | C. `If-Match` / ETag による条件付き更新 | ❌ | Drive API v3 では使えない |

- Drive の一覧（`listFiles()`）は **`nextPageToken` が返らなくなるまで全ページを取得**する（`pageSize=100`、`fields=nextPageToken,files(...)`）。同名確認・リンク表示・「開く」はこの全件リストに対して行う。

### 2.5 アップロード方式: multipart（5MB まで）。超過は明示エラー、分割アップロードは実機確認後に判断

ここでの 5MB は、Google の仕様で **simple / multipart アップロードの対象が「5MB 以下のファイル」**とされていることに由来する。Drive の容量や 1 ファイルの最大サイズ（5TB）とは別物。
Google はリクエスト全体（メタデータ + 境界 + ファイル）の上限を明記していないため、本計画では**安全側のアプリ側制限**として「multipart 本文全体が 5MB 以下」を送信前に確認する。
したがって実際の制限は HTML 単体のサイズではなく **multipart 本文全体のバイト数**（下記の判定の項）。メタデータは数百バイトなので目安としては HTML がほぼ全てで、テキストだけのデッキは数十 KB、実質的に画像（base64 で元の約 1.33 倍）が支配し、元画像の合計が 3.6MB 程度で上限に達する。
分割アップロード（案 B）を採れば上限はなくなる。

| 案 | 判断 | 理由 |
|---|---|---|
| **A. `uploadType=multipart`（メタデータ + 本文を 1 リクエスト、上限 5MB）（採用）** | ✅ | 新規は `POST /upload/drive/v3/files`、更新は `PATCH /upload/drive/v3/files/{id}`。1 リクエストで名前・親フォルダ・`appProperties` と本文を同時に送れる。本文は UTF-8 のテキストなので `Content-Type: text/html; charset=UTF-8` パートで送る |
| B. `uploadType=resumable`（初期化 → `PUT` の 2 リクエスト、サイズ上限なし） | ⏸ 保留 | 5MB 超の HTML（base64 画像が多いデッキ）に必要。初期化応答の `Location` ヘッダーをブラウザが読めるか（CORS の `Access-Control-Expose-Headers`）は認証なしでは確認できなかった（2026-10-28 の 401 応答には含まれず、200 応答は未確認）。Phase 2 の実機確認で `Location` が読めれば Phase 1 の後に追加する（コードは `uploadFile()` の内部分岐のみ） |
| C. 5MB 超は画像を Drive の別ファイルにする | ❌ | 1 プロジェクト 1 ファイルの対応（2.4）が崩れ、別端末で開くときに画像ファイルの取得と再結合が要る |

- 判定は **実際に送る multipart 本文全体**（メタデータ JSON + 境界 + HTML。`buildMultipartBody()` の戻り値）を `new TextEncoder().encode(body).length`（**バイト**。日本語は `length` の約 3 倍になるので文字数で判定しない）で測り、`MULTIPART_LIMIT_BYTES = 5 * 1024 * 1024` を超えたら
  送信前に `CloudStorageError('too_large')`。Google の仕様は「multipart は 5MB 以下のファイルをメタデータと一緒に送る」で、リクエスト全体の上限が 5MB とは明記していない。本計画は**安全側のアプリ側判定**として「送信データ全体が 5MB 以下」を条件にする（HTML だけで 5MB を超えるものは当然弾かれ、メタデータ分の余裕を別途取る必要がない）。
  文言: 「このアプリのアップロード上限（送信データ全体 5MB）を超えています（送信サイズ 6.4MB）。画像を小さくするか枚数を減らしてください」。上限値は `formatMB(MULTIPART_LIMIT_BYTES)` から出す（ハードコードしない）。
  表示は `formatMB(bytes)` = `(bytes / 1024 / 1024).toFixed(2)` で統一する（上限は「5.00MB」ではなく「5MB」と表示するため、整数 MB は小数なしにする）。判定の場所は `GoogleDriveProvider.uploadFile()`（本文を組み立てた直後、`fetch` の前）。README には「Drive の仕様上 multipart は 5MB 以下のファイルが対象。本アプリは送信データ全体（メタデータ込み）が 5MB 以下であることを送信前に確認する」と、Drive の上限とアプリ側判定を区別して書く。
- multipart 本文は `buildMultipartBody(metadata, content, boundary)` の純粋関数で組み立て（`--boundary\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{json}\r\n--boundary\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n{html}\r\n--boundary--`）、
  `fetch` の `body` には文字列をそのまま渡す（ブラウザが UTF-8 でエンコードする）。`Content-Type: multipart/related; boundary=...` をヘッダーで指定。

### 2.6 UI: プロジェクト管理モーダルを 2 タブにする（「このブラウザ」「☁️ Google Drive」）

| 案 | 判断 | 理由 |
|---|---|---|
| **A. `ProjectManagerModal` にタブを足し、Drive 側の一覧と接続状態は「☁️ Google Drive」タブに置く。ローカル一覧の各行に「☁️ アップロード」とリンク表示を足す（採用）** | ✅ | 「保存する・開く」の入口を 1 つに保てる。ローカル一覧は既に 5 ボタンあるので、Drive の一覧を同じ画面に並べると収まらない |
| B. メニューに「☁️ クラウド」ボタンを足して別モーダル | ❌ | ローカルとクラウドの対応（どのプロジェクトがリンク済みか）が見えなくなる |
| C. Google Picker でファイルを選ぶ | ❌ | もう 1 本外部スクリプトが要り、Picker は `drive.file` と組み合わせると「開いたファイルにアクセス権を付与」する用途になる。自分のフォルダ内の一覧で足りる |

タブの内容:

```
[ このブラウザ ]  [ ☁️ Google Drive ]

── このブラウザ（既存 + 追記）──────────────────────────────
現在の内容をプロジェクトとして保存  [名前] [💾 新規保存] [📌 バージョンを保存]
保存済みプロジェクト
  勉強会スライド          最終更新: 2026-10-28 09:00   ☁️ Drive 同期: 2026-10-28 09:05
  [📂 開く][💾 上書き][📌 バージョン保存][📜 履歴][☁️ アップロード][🗑️ 削除]

── ☁️ Google Drive ────────────────────────────────────────
（未設定）  このビルドには Google クライアント ID が設定されていません。docs/GOOGLE_DRIVE_SETUP.md を参照してください。
（未接続）  [🔐 Google アカウントで接続]   このアプリが作成したファイルだけにアクセスします（drive.file）。
（接続中）  user@example.com  [🔄 一覧を更新] [⏏ 切断]
            現在の内容を Drive に保存  [名前] [☁️ アップロード]
            「スライドエディタ」フォルダのファイル
              勉強会スライド.html   更新: 2026-10-28 09:05  1.2MB   ← このブラウザの「勉強会スライド」とリンク
              [📂 開く] [🗑️ Drive から削除]
```

- 接続状態・一覧・処理中フラグは `hooks/useCloudStorage.ts` が持つ。`status: 'unconfigured' | 'disconnected' | 'connecting' | 'connected'`、`user`、`files`、`isBusy`、`error`、
  `connect()` / `disconnect()` / `refreshFiles()` / `uploadProject(project)` / `uploadCurrent(name, html)` / `openFile(file)` / `deleteFile(file)`。
  API 呼び出しは `withAuth(fn)` でくるみ、`unauthorized` のときは非対話で再取得して 1 回だけやり直し、だめなら対話的に再接続を促す。
- 「☁️ Google Drive」タブを**開いたとき**に GIS を読み込み、`accountHint` があれば非対話（`prompt: ''`）で接続を試みる。失敗しても何も出さず「接続」ボタンを表示する
  （ポップアップブロッカーに引っかかるのはユーザー操作なしの呼び出しなので、失敗時は必ずボタン＝クリック起点に戻す）。
- 処理中はボタンを `disabled` にし、ステータスバーに「Google Drive にアップロード中…」「Google Drive から読み込み中…」を出す。完了・失敗は既存どおり 2 秒（失敗は 5 秒）表示。
- Drive 一覧の行は `findProjectByCloudFile()` でリンク先ローカル名を添える。「開く」で上書きされるローカルプロジェクトが分かるようにする（ファイル ID は Drive 全体で一意なので、一覧に出ている＝接続中アカウントのファイルであり、照合は不要）。
- ローカル行のリンク表示は接続中アカウントと照合する（2.11）: 一致 → 「☁️ Drive 同期: <日時>」、不一致 → 「☁️ 別アカウント（a@example.com）の Drive にリンク」、未接続 → 「☁️ Drive 同期: <日時>（a@example.com）」。

### 2.7 設定と配布: `NEXT_PUBLIC_GOOGLE_CLIENT_ID`、Google Cloud 側の手順は別ドキュメント

```ts
// lib/cloudStorage/cloudStorageConfig.ts
export const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || ''
export const CLOUD_FOLDER_NAME = 'スライドエディタ'
export const MULTIPART_LIMIT_BYTES = 5 * 1024 * 1024   // multipart 本文全体（メタデータ + 境界 + HTML）に対するアプリ側の上限（2.5）
export function isCloudStorageConfigured(): boolean { return GOOGLE_CLIENT_ID !== '' }
```

- `.env.local.example` に `NEXT_PUBLIC_GOOGLE_CLIENT_ID=` を追記。`deploy.yml` の `env` に `NEXT_PUBLIC_GOOGLE_CLIENT_ID: ${{ secrets.NEXT_PUBLIC_GOOGLE_CLIENT_ID }}` を追加（未設定なら空文字 → タブは「未設定」表示。ビルドは失敗しない）。
- Google Cloud 側（ユーザー作業、Phase 0）: Google の本番化ガイドに従い、**開発用と本番用で Google Cloud プロジェクトを分ける**（同意画面の公開ステータス・テストユーザー・承認済み生成元を混ぜない）。

  | | 開発用（例: `slide-editor-dev`） | 本番用（例: `slide-editor-prod`） |
  |---|---|---|
  | 同意画面 | 外部、公開ステータス「テスト」、テストユーザーに自分のアカウント | 外部、公開ステータス「本番」（`drive.file` は非機密なので審査不要） |
  | OAuth クライアント ID | ウェブアプリケーション。承認済みの JavaScript 生成元: `http://localhost:3000`、`http://localhost:8280`（dev コンテナのホスト側ポート） | ウェブアプリケーション。承認済みの JavaScript 生成元: `https://<本番ドメイン>` のみ |
  | クライアント ID の置き場所 | `.env.local` の `NEXT_PUBLIC_GOOGLE_CLIENT_ID`（git 管理外） | GitHub Secrets の `NEXT_PUBLIC_GOOGLE_CLIENT_ID`（`deploy.yml` がビルド時に埋め込む） |

  どちらも Google Drive API を有効化し、スコープは `drive.file` だけ。リダイレクト URI は不要（トークンモデルはポップアップ内で完結）。生成元に IP アドレスは登録できないので、dev は `localhost` でアクセスする。
  開発用のファイルと本番用のファイルは同じ Google アカウントの Drive に「スライドエディタ」フォルダとして**同じ場所**にできる（アプリ＝クライアント ID が違うため、`drive.file` の可視範囲はそれぞれ自分が作ったファイルに限られる。開発ビルドで作ったファイルは本番ビルドの一覧には出ない）。README にこの点を注記する。
  手順と画面はこの計画書とは別に `docs/GOOGLE_DRIVE_SETUP.md` に書く（README からリンク）。
- 同意画面の公開ステータスが「テスト」の間は登録したテストユーザー（最大 100 人）しか接続できない。`drive.file` は非機密なので「本番」に切り替えても審査は不要（2.2）。

### 2.8 エラーの分類と文言

`CloudStorageError` に `code` を持たせ、UI は `code` で文言を選ぶ（`lib/cloudStorage/cloudStorageErrors.ts` の `toUserMessage()`）。`fetch` の例外・HTTP ステータス・GIS のエラーをここで一本化する。

| `code` | 発生源 | 文言（ステータスバー / タブ内） |
|---|---|---|
| `unconfigured` | クライアント ID が空 | このビルドには Google クライアント ID が設定されていません |
| `gis_load_failed` | GIS スクリプトの `onerror` | Google の認証ライブラリを読み込めませんでした。ネットワークや広告ブロッカーの設定を確認してください |
| `popup_blocked` | `error_callback: popup_failed_to_open` | ポップアップがブロックされました。このサイトのポップアップを許可してから再度お試しください |
| `consent_denied` | `error_callback: popup_closed` / `access_denied` | Google アカウントの接続がキャンセルされました |
| `unauthorized` | HTTP 401（再取得して 1 回リトライ後も失敗） | Google Drive との接続が切れました。再度接続してください |
| `forbidden` | HTTP 403 | Google Drive へのアクセスが拒否されました（権限または容量の上限） |
| `not_found` | HTTP 404、または `files.get` の `trashed: true`（ゴミ箱。完全削除までは 404 にならない） | Drive 上にファイルが見つかりません（削除された可能性があります） |
| `too_large` | 送信前のサイズ判定（multipart 本文全体） | このアプリのアップロード上限（送信データ全体 5MB）を超えています（送信サイズ X.XX MB）。画像を小さくするか枚数を減らしてください（上限値は `MULTIPART_LIMIT_BYTES` から計算） |
| `account_changed` | トークン再取得後の `about.get` で `user.id` が操作開始時と異なる（`withAuth`）、または `commitCloudOpen()` 時に準備時と異なる | 接続中の Google アカウントが b@example.com に変わったため操作を中止しました。内容は変更されていません。一覧を更新して再度お試しください |
| `link_not_saved` | アップロード成功後の `updateProjectCloudLink()` 失敗（`link` を添える） | Google Drive には保存されましたが、このブラウザへのリンク情報の保存に失敗しました（…）「🔁 リンクを再試行」を押してください。再試行せずに Drive から「📂 開く」と、別のローカルプロジェクトとして保存されます |
| `offline` | `navigator.onLine === false` | オフラインのため Google Drive に接続できません |
| `network` | `fetch` の例外 | Google Drive との通信に失敗しました。時間をおいて再度お試しください |
| `unknown` | その他（5xx 等、`message` にステータス） | Google Drive でエラーが発生しました（HTTP 500） |

`console.error` には元の例外（`cause`）を残す。トークンはログに出さない。

### 2.9 変更しないもの・今回やらないこと

- 自動同期（保存時アップロード／起動時ダウンロード）、設定・バージョン履歴の同期、Dropbox / OneDrive / File System Access API、Google Picker、Drive 上のフォルダ分け・リネーム
- `useAutoSave` / `versionStorage` / `imageStorage` の保存形式とキー（`convertStorageImagesToDataURI` の純粋関数化は内部分離のみで、呼び出し側の挙動は不変）
- ローカル「削除」の挙動（Drive には触れない。確認文の追記のみ）
- `lambda/` と既存の `NEXT_PUBLIC_LAMBDA_API_URL` / `NEXT_PUBLIC_API_KEY`
- 将来の拡張候補（別タスク）: (0) **表示用の自己完結 HTML を書き出す機能**（プレビュー処理後の HTML にスライド CSS・画像・グラフ／数式／コードの描画に必要な CSS と JS をインライン化して 1 ファイルにする。Drive 連携とは独立したローカルのエクスポート。KaTeX フォント約 300KB・Chart.js 約 200KB・KaTeX JS 約 270KB を抱えるためサイズ設計が要る）、(1) リンク済みプロジェクトの「上書き保存」時に同時アップロードするオプトイン、(2) 5MB 超の分割アップロード（2.5 案 B、実機確認後）、
  (3) `CloudStorageProvider` の 2 つ目の実装、(4) 設定の同期、(5) アップロード後の `revisions.list` による上書き検知（2.4 案 B）

### 2.10 `saveProject()` は保存失敗を例外で伝える（前提の不具合修正）

現行の `saveProject()`（`lib/projectStorage.ts`）は、本文 `localStorage.setItem(PROJECT_CONTENT_PREFIX + id, html)` が失敗（容量不足の `QuotaExceededError` 等）しても
`console.error` して処理を続け、一覧には新しい `updatedAt` の項目が残る。呼び出し元には成功として `ProjectMeta` が返るため、
「保存しました」と表示されるのに本文がない（新規）／古いままである（上書き）状態になる。本件では「ローカルに保存できたものだけを Drive に送る」「Drive の内容をローカルに書けたときだけリンクする」が前提になるので、ここを直す。

書き込みは「本文 → 一覧」の順で行い、どちらで失敗しても**呼び出し前の状態に戻してから**例外を投げる。巻き戻しのために、書く前に元の値を保持する。

```ts
// lib/projectStorage.ts（saveProject の骨格）
const prevList = loadProjectsFromStorage()                                  // 一覧の元の値（並び替え前のコピー）
const prevContent = existing ? localStorage.getItem(contentKey) : null       // 上書きなら元の本文、新規なら null
try {
  localStorage.setItem(contentKey, htmlContent)                             // (1) 本文
} catch (e) {
  throw new ProjectSaveError('プロジェクトの保存に失敗しました（ブラウザのストレージ容量不足の可能性があります）', e)   // 一覧はまだ触っていない
}
try {
  localStorage.setItem(PROJECTS_KEY, JSON.stringify(nextList))              // (2) 一覧（name / updatedAt / cloud を含む）
} catch (e) {
  try {
    if (prevContent === null) localStorage.removeItem(contentKey)           // 新規: 書いた本文を消す
    else localStorage.setItem(contentKey, prevContent)                      // 上書き: 元の本文に戻す（直前まで入っていた大きさなので通常は成功する）
  } catch (restoreError) {
    console.error('保存失敗後の本文の復元にも失敗しました:', restoreError)   // 本文だけ新しい状態が残る。メッセージで知らせる
    throw new ProjectSaveError('プロジェクトの保存に失敗し、元の内容の復元にも失敗しました。「📜 履歴」から以前のバージョンを確認してください', e)
  }
  throw new ProjectSaveError('プロジェクトの保存に失敗しました（ブラウザのストレージ容量不足の可能性があります）', e)
}
```

- (1) 本文で失敗 → 一覧は未変更なので、そのまま例外。
- (2) 一覧で失敗 → 本文を元に戻す。新規なら本文キーを削除、**上書きなら保持しておいた元の本文を書き戻す**（例外を返しても古い本文が残るとは限らないため）。
  書き戻しにも失敗した場合（極端な容量不足）は、その旨を含む別メッセージで例外にし、ユーザーが「📜 履歴」で確認できるよう促す。
- `options.cloud` を受け取れるようにし、「開く」の確定では本文とリンクを **(2) の 1 回の一覧書き込み**で保存する。リンクだけが失敗する段階をなくすのが目的（下記）。
- 既存の呼び出し元 2 箇所（`ProjectManagerModal` の `handleSaveNew` / `handleOverwrite`）は `try / catch` で受けて `alert` し、ステータスの「保存しました」を出さない。
- クラウド側: `uploadCurrent()` は `saveProject()` が成功したときだけアップロードに進む。
- `commitCloudOpen()` は `saveProject(content, name, existingId?, { cloud: link })` を 1 回呼ぶだけにする。成功すれば本文とリンクが揃って保存されており、失敗すれば `saveProject()` 内で巻き戻されているので、
  「本文は置き換わったがリンクがない」という部分成功は**起こらない**。失敗時はアラートのみで、エディタは差し替えない。
- `updateProjectCloudLink()`（アップロード後のリンク更新）は一覧だけを書くので巻き戻し対象はなく、失敗は例外にする。アップロード自体は済んでいるため、
  `uploadProjectToCloud()` は例外を握りつぶさず、**成功したリンク情報を添えた `CloudStorageError('link_not_saved', …, { link })`** を投げる。
  フック側はそのリンクを `pendingLinks`（メモリ、`projectId → ProjectCloudLink`）に保持し、次の復旧手順を提供する（「開く」では復旧できない。リンク未保存の状態で `findProjectByCloudFile()` は元のローカルを見つけられず、**別のローカルプロジェクトとして保存される**ため）。
  - ローカル行に「⚠️ Drive リンク未保存 [🔁 リンクを再試行]」を表示し、押すと `updateProjectCloudLink(projectId, pendingLink)` をやり直す。成功したら `pendingLinks` から外し通常の「☁️ Drive 同期: …」表示に戻る。
    再試行は**接続中で、かつ `user.id === pendingLink.accountId` のときだけ**有効にする（2.11）。別アカウントで接続中・未接続のときはボタンを無効にし、「このリンクは a@example.com のアカウントでアップロードしたものです。そのアカウントで接続し直してから再試行してください」と表示する。
  - その行の「☁️ アップロード」は `resolveEffectiveLink()`（2.11、**接続中アカウントに一致する `pendingLinks` を保存済みリンクより優先**）で実効リンクを決める。再アップロードは同じ `fileId` への `PATCH` になり、同名ファイルが増えない。成功時に再度 `updateProjectCloudLink()` を試みる。
  - アラート文言: 「Google Drive には保存されましたが、このブラウザへのリンク情報の保存に失敗しました（ストレージ容量不足の可能性）。空き容量を確保してから「🔁 リンクを再試行」を押してください。再試行せずに Drive から「📂 開く」と、別のローカルプロジェクトとして保存されます」。
  - `pendingLinks` はページを再読み込みすると失われる。その後は本当に未リンクになるので、ローカル行には何も出ず、Drive から「開く」と別プロジェクトになる（アラート文言どおり）。モーダルを閉じても失われない（フックは `HamburgerMenu` 配下でモーダルより長生き）。

### 2.11 リンクと `pendingLinks` はアカウントに紐づける（別アカウントへの切り替え対策）

Drive のファイル ID は**アカウントごと**の権限で見えるもので、アカウント A でアップロードしたファイルは B のトークンでは `getFile()` が 404 になる。
リンク情報（`ProjectMeta.cloud`）と `pendingLinks` にアカウント識別子を持たせないと、A → B に接続し直したあとで次の誤動作が起きる。

- 「🔁 リンクを再試行」が A のファイル ID を B 接続中のローカルに保存し、B の Drive にはないファイルへのリンク表示になる。
- リンク済みプロジェクトの「☁️ アップロード」が `getFile()` の 404 を「削除された可能性」と誤って案内し、B の Drive に新規作成して A へのリンクを黙って上書きする。

方針:

| 項目 | 決定 |
|---|---|
| 識別子 | `about.get` の `user.permissionId` を `CloudUser.id` として使う（Google 内で安定。メールアドレスは変更され得るため表示専用）。`ProjectCloudLink.accountId` / `accountEmail`、`pendingLinks` の各エントリ（`ProjectCloudLink` そのもの）に保存する |
| 再試行 | 接続中かつ `user.id === pendingLink.accountId` のときだけ実行できる。それ以外はボタンを無効化し、どのアカウントで接続し直せばよいかを表示する（2.10） |
| リンク済みの「☁️ アップロード」 | `getFile()` の**前に** `cloud.accountId !== user.id` を判定。不一致なら「このプロジェクトは a@example.com の Drive にリンクされています。接続中の b@example.com の Drive に新しいファイルとして保存しますか？（a@example.com とのリンクは解除されます）」を確認し、OK なら未リンク扱いで新規作成して `cloud` を B のリンクで置き換える。キャンセルなら何もしない。404 の文言（「削除された可能性」）は同一アカウントのときだけ出る |
| 「開く」 | 一覧に出るファイルは接続中アカウントのものなので照合不要。`prepareCloudOpen()` が接続中の `CloudUser` を `plan.account` に捕捉し、`commitCloudOpen()` はそれをリンクの `accountId` / `accountEmail` に書く（4.2）。確定時に接続中アカウントが `plan.account.id` と違っていれば（確認ダイアログ中にトークン再取得で切り替わった稀なケース）保存せずエラーにする（別アカウントのリンクがあったローカルを上書きした場合は、リンクも B に置き換わる） |
| 実効リンクの優先順位（アップロード） | `resolveEffectiveLink(project, pendingLinks, user)` で決める。**(1) `pendingLinks.get(project.id)` があり `accountId === user.id` → それ**（このアカウントで直近に成功したアップロード先。保存済みリンクが別アカウント A のままでも B のファイルに `PATCH` し、B 側にファイルを重複させない。成功時の `updateProjectCloudLink()` で A のリンクが B に置き換わる）。(2) なければ `project.cloud` があり `accountId === user.id` → それ。(3) `project.cloud` が別アカウント → 確認のうえ未リンク扱い（上記）。(4) どれもなし → 未リンク。接続中アカウントと一致しない `pendingLinks` は無視する（再試行も無効） |
| 「Drive から削除」 | ファイル ID で `findProjectByCloudFile()` し、ヒットしたローカルのリンクを外す（ファイル ID は Drive 全体で一意なので、別アカウントのリンクを誤って外すことはない） |
| 切断・再接続 | `disconnect()` は `revoke` のあと **`slideEditor_cloudStorage_v1` のキー全体**（`accountHint` と `folders`）を削除する。`ProjectMeta.cloud` と `pendingLinks` は消さない（どちらも `accountId` を持つので、どのアカウントで再接続すべきかが分かる）。再接続後の表示・操作はすべて `user.id` との照合で決まる |
| キャッシュの形式 | `slideEditor_cloudStorage_v1` = `{ provider, accountHint?, folders: { [accountId]: folderId } }`（2.2）。`folders` をアカウント別にするのは、接続中のトークン再取得で別アカウントに切り替わったとき（下記）に A のフォルダ ID を B で使わないため |
| 接続中のアカウント変化 | 非対話のトークン再取得（2.2）は Google 側のセッション次第で別アカウントのトークンを返し得る。**新しいトークンを得るたびに `about.get` で `user.id` を確認**し、変わっていればアカウント切り替えとして扱う（`user` 更新・一覧更新・`folders[user.id]` でフォルダ再解決。リンク表示と `pendingLinks` の照合は `user.id` に従って自動的に切り替わる）。**進行中の操作は続行しない**: `withAuth` は操作開始時のアカウント ID（`expectedAccountId`）を受け取り、再取得後の `user.id` が違えば `fn` を再実行せず `CloudStorageError('account_changed')` で中止する（4.3）。A のリンクで組み立てた `getFile()` / `uploadFile()` が B のトークンで続いて 404 を「削除された可能性」と誤判定する経路を塞ぐ。ユーザーは B の状態で改めて操作する（実効リンクは `resolveEffectiveLink()` で B 基準に決まる） |
| 表示 | ローカル行: 一致「☁️ Drive 同期: <日時>」／不一致「☁️ 別アカウント（a@example.com）の Drive にリンク」／未接続「☁️ Drive 同期: <日時>（a@example.com）」（2.6） |
| 旧データ | `accountId` のないリンク（本機能リリース後には存在しないが、型上は必須にする）は想定しない。開発中のデータは作り直す |

`accountHint`（2.2）はアカウント選択画面を省くためのメールアドレスで、照合には使わない。

---

## 3. ファイル構成

```
lib/cloudStorage/types.ts                 # 新規: CloudProviderId / CloudFileMeta / CloudUser / ProjectCloudLink / CloudStorageProvider / CloudStorageError（2.1 / 2.4 / 2.8）
lib/cloudStorage/cloudStorageConfig.ts    # 新規: NEXT_PUBLIC_GOOGLE_CLIENT_ID、フォルダ名、サイズ上限、isCloudStorageConfigured()（2.7）
lib/cloudStorage/cloudStorageErrors.ts    # 新規: CloudStorageError、HTTP/GIS/fetch 例外 → code の変換、toUserMessage()（2.8）
lib/cloudStorage/cloudStorageCache.ts     # 新規: localStorage 'slideEditor_cloudStorage_v1'（{ accountHint?, folders: { accountId → folderId } }）の読み書き・キー全体の削除（2.2 / 2.11）
lib/cloudStorage/googleDriveAuth.ts       # 新規: GIS スクリプト注入、トークン取得（メモリ保持）、revoke（2.2）
lib/cloudStorage/authGuard.ts             # 新規: runWithAccountGuard()（トークン取得 → about.get でアカウント照合 → fn、401 で 1 回だけ再試行、アカウント変化で account_changed）（2.11 / 4.3）
lib/cloudStorage/googleDriveClient.ts     # 新規: Drive v3 REST（about.get / files.list / files.create|update multipart / files.get alt=media / files.update trashed）、buildMultipartBody()（2.3 / 2.5）
lib/cloudStorage/googleDriveProvider.ts   # 新規: CloudStorageProvider の Google Drive 実装（フォルダ解決を含む）（2.1 / 2.3）
lib/cloudStorage/projectCloudSync.ts      # 新規: prepareHtmlForCloud / toCloudFileName / toProjectName / byteLength / isRemoteNewer と、アップロード・開く（prepare / confirm 文面 / commit の 2 段階）・削除の手順（2.4）
lib/imageStorage.ts                       # 変更: convertStorageImagesToDataURI を「画像マップを引数に取る純粋関数 + localStorage ラッパー」に分離（2.3）
lib/projectStorage.ts                     # 変更: ProjectMeta.cloud、updateProjectCloudLink()、findProjectByCloudFile()（2.4）、saveProject() の失敗を巻き戻して例外に（2.10）
hooks/useCloudStorage.ts                  # 新規: 接続状態・一覧・操作・withAuth リトライ（2.6）
types/google-gsi.d.ts                     # 新規: window.google.accounts.oauth2 の最小型（initTokenClient / requestAccessToken / revoke）。@types パッケージは追加しない
components/ProjectManager/ProjectManagerModal.tsx   # 変更: タブ化、ローカル行に「☁️ アップロード」とリンク表示、削除確認文の追記（2.6）、handleSaveNew / handleOverwrite の try/catch（2.10）
components/ProjectManager/CloudStorageTab.tsx       # 新規: 「☁️ Google Drive」タブの中身（2.6）
components/ProjectManager/ProjectManagerModal.module.css  # 変更: タブ・リンクバッジ・Drive 一覧のスタイル（既存クラスを流用）
.env.local.example                        # 変更: NEXT_PUBLIC_GOOGLE_CLIENT_ID を追記（2.7）
.github/workflows/deploy.yml              # 変更: env に NEXT_PUBLIC_GOOGLE_CLIENT_ID を追加（2.7）
README.md                                 # 変更: 「☁️ Google Drive 連携」の説明、設定手順へのリンク、外部接続の注記
WELLBEING_EVALUATION.md                   # 変更: クラウドストレージ連携を ✅ に、Phase 5 を完了に
docs/GOOGLE_DRIVE_SETUP.md                # 新規: Google Cloud コンソールの設定手順（2.7）
docs/CLOUD_STORAGE_PLAN.md                # 本書
```

---

## 4. 実装詳細

### 4.1 Drive クライアント（`googleDriveClient.ts`）

使う API は 6 つ。すべて `Authorization: Bearer <token>` を付けた `fetch`。

| 用途 | リクエスト |
|---|---|
| 接続ユーザー | `GET /drive/v3/about?fields=user(displayName,emailAddress,permissionId)`（`permissionId` を `CloudUser.id` にする） |
| フォルダ検索 | `GET /drive/v3/files?q=mimeType='application/vnd.google-apps.folder' and name='スライドエディタ' and trashed=false&fields=files(id)`（`q` は `encodeURIComponent`） |
| フォルダ作成 | `POST /drive/v3/files` body `{ name, mimeType: 'application/vnd.google-apps.folder', appProperties: { slideEditor: 'folder' } }` |
| 一覧 | `GET /drive/v3/files?q='<folderId>' in parents and trashed=false and mimeType='text/html'&fields=nextPageToken,files(id,name,modifiedTime,size)&orderBy=modifiedTime desc&pageSize=100`。応答に `nextPageToken` があれば `&pageToken=<token>` を付けて続きを取り、なくなるまで繰り返して結合する（`listFiles()` の戻り値は全件） |
| メタ取得 | `GET /drive/v3/files/<id>?fields=id,name,modifiedTime,size` |
| 新規 / 更新 | `POST /upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size` / `PATCH /upload/drive/v3/files/<id>?uploadType=multipart&fields=...`（新規のみメタデータに `parents: [folderId]`、`appProperties: { slideEditor: 'project' }`） |
| 本文取得 | `GET /drive/v3/files/<id>?alt=media` → `response.text()` |
| 削除 | `PATCH /drive/v3/files/<id>` body `{ trashed: true }` |

```ts
// lib/cloudStorage/googleDriveClient.ts（抜粋）
export function buildMultipartBody(metadata: object, content: string, boundary: string): string {
  return [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    '',
    content,
    `--${boundary}--`,
    '',
  ].join('\r\n')
}

async function driveFetch(token: string, url: string, init: RequestInit = {}): Promise<Response> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new CloudStorageError('offline', 'オフラインです')
  let res: Response
  try {
    res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } })
  } catch (e) {
    throw new CloudStorageError('network', 'Google Drive との通信に失敗しました', e)
  }
  if (!res.ok) throw await CloudStorageError.fromResponse(res)   // 401/403/404/その他 → code
  return res
}
```

### 4.2 同期の手順（`projectCloudSync.ts`）

```ts
export function prepareHtmlForCloud(html: string, images: StoredImages): string   // images/<name> → data URI（未登録の参照はそのまま）
export function toCloudFileName(projectName: string): string  // 制御文字を除去し trim、空なら 'スライド'、末尾に .html
export function toProjectName(fileName: string): string       // 末尾の .html / .htm を外す（大文字小文字無視）
export function byteLength(s: string): number                 // new TextEncoder().encode(s).length
export function isRemoteNewer(link: ProjectCloudLink, remote: CloudFileMeta): boolean  // remote.modifiedTime > link.remoteModifiedTime

export async function uploadProjectToCloud(
  provider: CloudStorageProvider,
  project: ProjectMeta,
  deps: { confirm: (msg: string) => boolean; existingFiles: CloudFileMeta[]; user: CloudUser; effectiveLink: EffectiveLink }   // user はリンクの accountId / accountEmail に書く
): Promise<ProjectCloudLink | null>   // null = ユーザーがキャンセル
// 1. content = loadProjectContent(project.id)（null なら not_found 相当のエラー）
// 2. html = prepareHtmlForCloud(content, getAllStoredImages())   // サイズ判定は provider.uploadFile() が multipart 本文全体に対して行い too_large を投げる（2.5）
// 3. リンク済み: provider.getFile(fileId) → isRemoteNewer → confirm → OK なら再度 getFile() して進んでいれば再 confirm（2.4）; 404 → confirm して新規へ
//    未リンク: existingFiles（全ページ）に同名があれば confirm
// 4. meta = provider.uploadFile({ fileId?, name, content: html })   // 3 の最後の getFile() の直後に送る
// 5. link = { provider: provider.id, fileId: meta.id, fileName: meta.name, remoteModifiedTime: meta.modifiedTime, syncedAt: now,
//             accountId: deps.user.id, accountEmail: deps.user.email }   // 接続中アカウントを必ず書く（2.11）
//    try { updateProjectCloudLink(project.id, link) } catch (e) { throw new CloudStorageError('link_not_saved', msg, e, { link }) }   // アップロードは済んでいる。リンクを添えて投げる（2.10）
//    return link
// ※ 引数 project の実効リンクは呼び出し側（フック）が resolveEffectiveLink() で決めて deps.effectiveLink に渡す

export type EffectiveLink =
  | { kind: 'linked'; link: ProjectCloudLink }                 // (1) 接続中アカウントの pendingLink、または (2) 接続中アカウントの保存済みリンク
  | { kind: 'other-account'; link: ProjectCloudLink }          // (3) 保存済みリンクが別アカウント → 確認のうえ未リンク扱い
  | { kind: 'unlinked' }                                       // (4)
export function resolveEffectiveLink(project: ProjectMeta, pendingLinks: ReadonlyMap<string, ProjectCloudLink>, user: CloudUser): EffectiveLink
// const pending = pendingLinks.get(project.id)
// if (pending && pending.accountId === user.id) return { kind: 'linked', link: pending }           // 保存済みより優先（2.11）
// if (project.cloud && project.cloud.accountId === user.id) return { kind: 'linked', link: project.cloud }
// if (project.cloud) return { kind: 'other-account', link: project.cloud }
// return { kind: 'unlinked' }

export interface CloudOpenPlan {
  file: CloudFileMeta
  content: string                       // ダウンロード済み本文（メモリ保持。まだどこにも書いていない）
  existing: ProjectMeta | null          // 上書き対象のローカル（リンク済み）。null なら新規作成
  localChangedSinceSync: boolean        // existing.updatedAt > existing.cloud.syncedAt
  account: CloudUser                    // ダウンロードしたときの接続中アカウント。commitCloudOpen() がリンクの accountId / accountEmail に書く（2.11）
}
export async function prepareCloudOpen(provider, file: CloudFileMeta, user: CloudUser): Promise<CloudOpenPlan>
// 1. content = provider.downloadFile(file.id)
// 2. existing = findProjectByCloudFile(provider.id, file.id); localChangedSinceSync を計算
// 3. return plan（account = user。localStorage には書かない）

export function buildCloudOpenConfirmMessage(plan: CloudOpenPlan, editorHasContent: boolean): string | null
// 2.4 の文面を組み立てる。確認が不要（エディタが空・新規作成・ローカル変更なし）なら null

export function commitCloudOpen(plan: CloudOpenPlan, currentUser: CloudUser): { project: ProjectMeta; content: string }
// 0. currentUser.id !== plan.account.id なら CloudStorageError('account_changed') を投げて何も書かない（確認ダイアログ中にアカウントが切り替わった稀なケース。2.11）
// 1. link = { provider, fileId: file.id, fileName: file.name, remoteModifiedTime: file.modifiedTime, syncedAt: now, accountId: plan.account.id, accountEmail: plan.account.email }
// 2. project = existing
//      ? saveProject(content, existing.name, existing.id, { cloud: link })
//      : saveProject(content, toProjectName(file.name), undefined, { cloud: link })   // 本文とリンクを 1 回の一覧書き込みで保存。失敗は例外（2.10）で巻き戻し済み → 何も変わっていない
// 3. return { project, content }（setHtmlContent とモーダルを閉じるのは呼び出し側。例外なら呼び出し側はアラートのみ）

export async function deleteCloudFile(provider, file: CloudFileMeta): Promise<void>
// provider.trashFile(file.id) → findProjectByCloudFile() にヒットするローカルの cloud を null に
```

`saveProject()` は `updatedAt` を更新し一覧を並べ直す既存関数を使う（失敗時の例外化は 2.10）。「開く」で既存ローカルを上書きするときもバージョン履歴（`saveVersion`）は**自動では積まない**（既存の「開く」「上書き」と同じ扱い）。
上書き前に退避したいときのために、確認文に「最終同期より後の変更があります」が出たときは、キャンセルして「📌 バージョン保存」をしてから開き直せる。

### 4.3 フック（`useCloudStorage.ts`）

```ts
export function useCloudStorage(): {
  status: 'unconfigured' | 'disconnected' | 'connecting' | 'connected'
  user: CloudUser | null
  files: CloudFileMeta[]
  isBusy: boolean
  error: string | null                       // toUserMessage() 済み
  connect: () => Promise<void>               // 対話的（ボタンから）
  tryReconnect: () => Promise<void>          // 非対話（タブを開いたとき、accountHint があるときだけ）
  disconnect: () => Promise<void>
  refreshFiles: () => Promise<void>
  uploadProject: (project: ProjectMeta) => Promise<void>      // resolveEffectiveLink(project, pendingLinks, user) で実効リンクを決める（2.11）
  uploadCurrent: (name: string, html: string) => Promise<void>
  pendingLinks: ReadonlyMap<string, ProjectCloudLink>         // アップロード成功後にリンク保存だけ失敗したプロジェクト（メモリ、2.10）
  retryLink: (projectId: string) => void                      // updateProjectCloudLink() をやり直す。成功で pendingLinks から外す
  openFile: (file: CloudFileMeta) => Promise<{ project: ProjectMeta; content: string } | null>
  deleteFile: (file: CloudFileMeta) => Promise<void>
}
```

- `withAuth(fn, expectedAccountId)`: 中身は `lib/cloudStorage/authGuard.ts` の `runWithAccountGuard()`（トークン取得・`about.get`・`fn` を注入できる純粋な手順。Node で検証する）。
  1. `getValidToken()` があればそのまま `fn(token)`（そのトークンは取得時に `about.get` で `expectedAccountId` のものと確認済み）。
  2. なければ非対話で取得 → **`about.get` で `user.id` を確認** → `expectedAccountId` と違えば `fn` を呼ばずに `account_changed`（フックは `user` / `files` / フォルダを新アカウントで更新してから投げる）。
  3. `fn` が `unauthorized` → 非対話で再取得 → 2 と同じ確認 → 同じアカウントなら 1 回だけ `fn` を再実行。違えば `account_changed` で中止（**再実行しない**）。
  4. 再取得も失敗なら `status = 'disconnected'` にしてエラー表示。
  すべての操作（`uploadProject` / `uploadCurrent` / `openFile` / `deleteFile` / `refreshFiles`）は開始時に `user.id` を `expectedAccountId` として渡す。`account_changed` を受けた操作は localStorage に何も書かず、2.8 の文言を出す。
  2 段階の「開く」は `prepareCloudOpen()` と `commitCloudOpen()` の両方で `plan.account.id` と照合する（4.2）。
- `connect()` 成功後に `about.get` で `user`（`id` = `permissionId`、`email`、`displayName`）を取り、`cloudStorageCache` に `accountHint` を保存、`ensureFolder()` → `folderId` をキャッシュ、`refreshFiles()`。
  `folderId` は `cloudStorageCache` の `folders[user.id]` に保存する（2.2 / 2.11 の形式）。`withAuth` が新しいトークンを得たときも `about.get` で `user.id` を確認し、変わっていれば `user` を差し替えて `folders[user.id]` でフォルダを再解決し、一覧を更新する（2.11「接続中のアカウント変化」）。
- `disconnect()`: `revokeToken()` → `slideEditor_cloudStorage_v1` のキー全体を削除 → `status = 'disconnected'`、`files = []`、`user = null`。ローカルの `ProjectMeta.cloud` は**残す**（再接続すればそのままリンクが使える）。`pendingLinks` も残す（各エントリが `accountId` を持ち、同じアカウントで再接続したときだけ再試行できる。2.11）。
- `canRetryLink(projectId)`: `status === 'connected' && user.id === pendingLinks.get(projectId).accountId`。`retryLink()` はこれが偽なら何もしない（UI 側でボタンを無効化）。
- `uploadProject()`: `resolveEffectiveLink()` の結果で分岐する。`linked` → そのリンクへ `PATCH`（接続中アカウントの `pendingLink` は保存済みリンクより優先。保存済みが別アカウント A でも B のファイルを更新し、成功時に `cloud` を B に置き換える）。`other-account` → 2.11 の確認を出し、OK なら未リンクとして新規作成（成功時に `cloud` を B のリンクで置き換え）。`unlinked` → 新規作成。
- `uploadProject()` / `uploadCurrent()` が `link_not_saved` を受けたら `pendingLinks.set(projectId, link)` して 2.10 のアラートを出す。`retryLink()` 成功、または再アップロード後の `updateProjectCloudLink()` 成功で `pendingLinks.delete(projectId)`。

### 4.4 モーダルの配線（`ProjectManagerModal.tsx` / `CloudStorageTab.tsx`）

- `activeTab: 'local' | 'cloud'` を state に持ち、モーダルを開くたびに `'local'` に戻す。
- ローカル行の「☁️ アップロード」→ `cloud.uploadProject(project)` → 成功で `refreshProjects()` と「プロジェクト「…」を Google Drive にアップロードしました」。
  `status !== 'connected'` のときは「☁️ Google Drive」タブに切り替えて接続を促す（ボタンは常に表示し、未接続時はタブ移動）。
- `CloudStorageTab` は `useCloudStorage()` の値を props で受け取り、`openFile()` の結果を `setHtmlContent` + `onClose` に繋ぐ（確認文は既存 `handleLoad` と同じ）。
- 既存の `handleDelete` の確認文: `project.cloud` があれば末尾に `\n（Google Drive 上のファイルは残ります）`。
- ローカル行: `cloud.pendingLinks.has(project.id)` のとき「⚠️ Drive リンク未保存」バッジと「🔁 リンクを再試行」ボタン（→ `cloud.retryLink(project.id)`、成功で「リンク情報を保存しました」、失敗で同じアラート）を表示する。`cloud.canRetryLink(project.id)` が偽ならボタンを `disabled` にし、`title` と行内の注記に「a@example.com で接続し直してください」を出す。
- ローカル行のリンク表示は `project.cloud.accountId` と `cloud.user?.id` を照合して 2.6 の 3 パターンを出し分ける。削除確認文もこのときは `project.cloud` と同様に「Drive 上のファイルは残ります」を足す。

---

## 5. 実装フェーズ

### Phase 0: Google Cloud の準備（ユーザー作業。Phase 1 と並行可）

- [x] **開発用** Google Cloud プロジェクトを作成し、Google Drive API を有効化。OAuth 同意画面（外部、公開ステータス「テスト」、スコープ `.../auth/drive.file`、テストユーザーに自分のアカウント）（2026-11-23 完了: プロジェクト `slide-editor-dev`。同意画面はテスト公開）
- [x] 開発用 OAuth クライアント ID（ウェブアプリケーション）を作成し、承認済みの JavaScript 生成元に `http://localhost:3000`・`http://localhost:8280` を登録 → `.env.local` の `NEXT_PUBLIC_GOOGLE_CLIENT_ID` に設定。dev サーバーは変更後に再起動（`docker compose restart`）（2026-11-23 完了: `.env.local` に設定。Next dev は `.env.local` の変更を自動で再読み込みするため再起動は不要だった）
- [x] **本番用** Google Cloud プロジェクトを別に作成し、Google Drive API を有効化。OAuth 同意画面（外部、スコープ `drive.file`）を作成し公開ステータスを「本番」にする（2026-11-25 完了: プロジェクト `slide-editor-prod`、アプリ名は開発用と同じ「スライドエディタ」。「本番」への公開にはブランディングのホームページ・プライバシーポリシー・利用規約の URL が必須のため、`/privacy/` `/terms/` ページを追加して登録）
- [x] 本番用 OAuth クライアント ID（ウェブアプリケーション）を作成し、承認済みの JavaScript 生成元に本番 `https://<ドメイン>` だけを登録 → GitHub Secrets の `NEXT_PUBLIC_GOOGLE_CLIENT_ID` に設定（PR マージ前までに）（2026-11-28 完了: 同意画面を「本番」に公開、生成元は `https://s-editor.donut-service.com` のみ、GitHub Secrets に登録済み）

### Phase 1: 実装

- [x] `lib/imageStorage.ts`: `convertStorageImagesToDataURI(html)` を `applyStoredImagesToHtml(html, images)`（純粋）+ 既存名のラッパーに分離。既存の呼び出し 2 箇所（`htmlProcessor.ts`）は無変更
- [x] `lib/projectStorage.ts`: `ProjectMeta.cloud?`、`updateProjectCloudLink()`、`findProjectByCloudFile()`。`saveProject()` の既存プロジェクト更新で `cloud` を保持する（スプレッドで引き継ぐ）
- [x] `lib/projectStorage.ts`: `saveProject()` を「本文 → 一覧」の順で書き、失敗時は元の本文（上書き時は保持した旧本文）と一覧を戻して例外にする。`options.cloud` を追加。`updateProjectCloudLink()` の失敗も例外に。`ProjectManagerModal` の `handleSaveNew` / `handleOverwrite` に try/catch + alert（2.10）
- [x] `lib/cloudStorage/types.ts`（`CloudUser.id`、`ProjectCloudLink.accountId` / `accountEmail`）/ `cloudStorageConfig.ts` / `cloudStorageErrors.ts` / `cloudStorageCache.ts`（`folderId` はアカウントごと） （実装メモ: provider の各メソッドは `token` を引数に取る形にし、認可は `googleDriveAuth` + `authGuard` が担う）
- [x] `types/google-gsi.d.ts`（`google.accounts.oauth2.initTokenClient` / `TokenClient.requestAccessToken` / `revoke` の最小型）
- [x] `lib/cloudStorage/googleDriveAuth.ts`（GIS 注入 1 回・トークンはメモリ・`error_callback` の変換・revoke）
- [x] `lib/cloudStorage/authGuard.ts`（`runWithAccountGuard()`。依存はすべて引数注入）
- [x] `lib/cloudStorage/googleDriveClient.ts`（4.1 の 8 リクエスト、一覧は `nextPageToken` で全ページ取得、`buildMultipartBody()`、`driveFetch()` のエラー変換）
- [x] `lib/cloudStorage/googleDriveProvider.ts`（フォルダ解決: キャッシュ → 検索 → 作成、404 で再解決）
- [x] `lib/cloudStorage/projectCloudSync.ts`（4.2。`resolveEffectiveLink()`、アップロードは確認後の再 `getFile()`、開くは `prepareCloudOpen(…, user)` / `buildCloudOpenConfirmMessage` / `commitCloudOpen(plan, currentUser)` の 2 段階。`confirm` は引数で受けて Node から差し替えられるようにする）
- [x] `hooks/useCloudStorage.ts`（4.3。`withAuth` の 401 リトライは 1 回、`pendingLinks` / `retryLink()` / `canRetryLink()`、`uploadProject()` の実効リンク解決とアカウント照合（2.11））
- [x] `components/ProjectManager/CloudStorageTab.tsx` と `ProjectManagerModal.tsx` のタブ化・「☁️ アップロード」・リンク表示・削除確認文（4.4）、CSS
- [x] `.env.local.example` / `deploy.yml` / `README.md` / `docs/GOOGLE_DRIVE_SETUP.md`
- [x] `grep -rn "accounts.google.com\|googleapis.com" lib hooks components app` のヒットが `lib/cloudStorage/` 配下だけであること（他の機能が Google に接続しないことの確認） （2026-11-22 確認: ヒットは `lib/cloudStorage/` 配下のみ）
- [x] `npx tsc --noEmit` が通る（`NODE_ENV=production npm run build` は PR 直前に 1 回だけ。dev サーバー稼働中は実行しない） （2026-11-22 確認）

### Phase 2: 検証

Node（純粋関数。`lib/cloudStorage/*.ts` と `lib/projectStorage.ts` / `lib/imageStorage.ts` を tsc で CommonJS に変換し、`localStorage` はメモリ実装を注入）: **2026-11-22 実施、27 件すべて成功（2026-11-24 に `getFileMeta` の `trashed` 判定を追加して 28 件）**（スクリプト: scratchpad `node-test/run.js`。`lib/cloudStorage/*.ts` / `projectStorage.ts` / `imageStorage.ts` を tsc で CommonJS に変換し、`@/` をエイリアス解決、localStorage はキー単位で throw できるメモリ実装）:

- [x] `buildMultipartBody()`: 境界・`\r\n`・2 パートの `Content-Type`・終端 `--boundary--` が仕様どおり。本文に `--boundary` と同じ文字列が現れないランダム境界を使う
- [x] `applyStoredImagesToHtml()`: `images/a.png` が data URI になる、未登録の参照はそのまま、既に data URI のものは不変。既存の `convertStorageImagesToDataURI()` と同じ結果
- [x] `prepareHtmlForCloud()` はソースを保つ（2.3 案 A）: `docs/all-features-template.html` に画像参照を足した入力で、出力から data URI を元の `images/` 参照に戻すと入力と完全一致。`<link rel="stylesheet" href="css/slide-styles.css">` が残り、`/vendor/` と `slide-chart-container` 初期化スクリプトが**含まれない**（`<script>` の個数が入力と同じ）
- [x] `byteLength()`: 日本語 1,000 文字で約 3,000 バイト。`uploadFile()` の `too_large` 判定が **multipart 本文全体**に対して `MULTIPART_LIMIT_BYTES` の境界で正しい（本文全体が上限ちょうど → `fetch` が呼ばれる、+1 バイト → `too_large` で `fetch` が呼ばれない）。HTML が小さくても長いファイル名のメタデータで超えれば弾かれる。エラー文言の上限表示が `formatMB(MULTIPART_LIMIT_BYTES)` = 「5MB」で、送信サイズも本文全体の値
- [x] `toCloudFileName()` / `toProjectName()`: 「勉強会スライド」↔「勉強会スライド.html」、空文字 → 「スライド.html」、`.HTML` も外す、制御文字の除去
- [x] `isRemoteNewer()`: 同時刻 → false、ミリ秒違い → true、ISO の比較が文字列で成立すること（Drive の `2026-10-28T00:00:00.000Z` 形式）
- [x] `updateProjectCloudLink()` / `findProjectByCloudFile()`: 既存の `ProjectMeta[]`（`cloud` なし）を読んでも壊れない、`saveProject(…, existingId)` で `cloud` が残る、`deleteProject()` で消える
- [x] `saveProject()` の失敗（メモリ実装の `setItem` をキー単位で throw させる）（2.10）:
      本文キーだけ throw → 例外、一覧は不変（新規なら項目が増えていない、上書きなら元の `updatedAt` / `cloud` のまま）／
      一覧キーだけ throw・新規 → 本文キーが残っていない／
      **一覧キーだけ throw・上書き → 本文キーが呼び出し前の旧本文に戻っている**／
      一覧キーと本文キーの 2 回目の書き込み（復元）も throw → 「復元にも失敗」の文言の例外になり `console.error` が出る／
      `options.cloud` 付きで成功 → 一覧の項目に `cloud` が入り、`loadProjectContent()` が新本文を返す／`options` なしの上書き → 既存の `cloud` が保持される
- [x] `uploadProjectToCloud()`: 偽 provider で、未リンク → `uploadFile` が `fileId` なしで呼ばれリンクが付く／リンク済み・リモートが新しい → `confirm` 文言が出てキャンセルなら `null`／確認 OK の間にさらに進んだ（2 回目の `getFile` が別の値）→ もう一度 `confirm`／404 → 確認後に新規作成して再リンク／`too_large` → `uploadFile` が呼ばれない／同名が 2 ページ目にあるケースでも同名確認が出る
- [x] `prepareCloudOpen()`: 呼んだ後も localStorage が不変（本文・一覧・リンク）。`localChangedSinceSync` が `updatedAt > syncedAt` のときだけ true。`buildCloudOpenConfirmMessage()`: エディタ空＋新規 → `null`、エディタあり → 「現在のエディタ内容は失われます」、リンク済み → 「保存内容も…置き換えます」、ローカル変更あり → 「最終同期…より後に…変更があります」の各文を含む
- [x] `commitCloudOpen()`: リンク済みローカルがあれば同じ `id` を上書き、なければ新規作成し、同じ一覧書き込みでリンクが付く（`setItem` の呼び出し回数が本文 1 回 + 一覧 1 回）。一覧キーが throw する状況では例外になり、本文は旧本文のまま・リンクなし・一覧不変（部分成功がない）。`deleteCloudFile()` でリンクが外れる
- [x] `updateProjectCloudLink()` の一覧キーが throw → 例外になり一覧は不変。`uploadProjectToCloud()` 経由では `code = 'link_not_saved'` でアップロード済みの `link`（`fileId` / `modifiedTime`）が添えられている。その `link` を実効リンクにして再度 `uploadProjectToCloud()` → 偽 provider の `uploadFile` が同じ `fileId` で呼ばれ、新規作成されない
- [x] アカウント照合（2.11）: `accountId: 'A'` のリンク済みプロジェクトを `user.id = 'B'` で `uploadProjectToCloud()` → `getFile()` が**呼ばれず**に別アカウントの確認文が出る。キャンセル → 何も変わらない。OK → `uploadFile` が `fileId` なしで呼ばれ、`cloud` が `accountId: 'B'` の新しいリンクに置き換わる。`user.id = 'A'` なら従来どおり `getFile()` → `PATCH`。`commitCloudOpen()` が書くリンクに `plan.account` の `accountId` / `accountEmail` が入り、`currentUser.id !== plan.account.id` なら `account_changed` で何も書かれない
- [x] `resolveEffectiveLink()`（2.11 の優先順位）: pending(B) + 保存済み(A) + user B → `linked` で **pending の `fileId`**（保存済みより優先）／pending(B) + 保存済み(A) + user A → `linked` で保存済み A（pending は無視、確認なし）／pending なし + 保存済み(A) + user B → `other-account`／保存済み(B) のみ + user B → `linked`／どれもなし → `unlinked`。
      続けて pending(B) + 保存済み(A) + user B で `uploadProjectToCloud()` → `getFile()` と `uploadFile()` が **pending の `fileId`** で呼ばれ（`PATCH`）、新規作成されず、成功後の `updateProjectCloudLink()` で `cloud` が B のリンクに置き換わる
- [x] `listFiles()`: 偽 Drive が `nextPageToken` 付きで 2 ページ（100 件 + 50 件）を返すとき 150 件が返り、`pageToken` が 2 回目のリクエストに渡る
- [x] `CloudStorageError.fromResponse()`: 401 / 403 / 404 / 500 → `unauthorized` / `forbidden` / `not_found` / `unknown`
- [x] `runWithAccountGuard()`（偽のトークン取得・`about`・`fn` を注入）: 有効トークンあり → `about` を呼ばず `fn` 1 回／トークンなし・再取得で同じアカウント → `fn` 1 回／トークンなし・再取得で別アカウント → `fn` 0 回・`account_changed`／`fn` が 1 回目 401・再取得で同じアカウント → `fn` 2 回・成功／`fn` が 1 回目 401・再取得で**別アカウント → `fn` は 1 回のまま**（再実行なし）・`account_changed`／2 回目も 401 → `unauthorized`
- [x] アップロード後のリンク: `uploadProjectToCloud()` が返す／保存するリンクに `accountId === deps.user.id`、`accountEmail === deps.user.email` が入っている（新規・PATCH・404 後の再作成・`link_not_saved` に添えるリンクのすべて）

ヘッドレス Chromium（dev サーバー。puppeteer のリクエスト横取りで `accounts.google.com/gsi/client` を**スタブ JS**（`initTokenClient` が即 `callback({ access_token, expires_in })` を呼ぶ）に、
`www.googleapis.com/*` を Node 側の**疑似 Drive**（multipart を解析して保存、list / get / alt=media / trashed を実装）に差し替える。本物の Google には接続しない）: **2026-11-22 Chromium 155 で実施、65 件すべて成功（2026-11-24 にゴミ箱ファイルへのアップロードのシナリオ 3 件を追加して 68 件）**（スクリプト: scratchpad `headless/run.js` + `fakeDrive.js` + `gisStub.js`。疑似 Drive は A / B の 2 アカウント、401 注入、ページング、multipart 解析を実装。ダミーのクライアント ID を `.env.local` に置いて dev サーバーに読み込ませた）:

- [x] クラウドタブを開くまで `accounts.google.com` へのリクエストが 0 件。開くと GIS が 1 回だけ読み込まれる
- [x] 「接続」→ `about` → フォルダ作成 → 一覧（0 件）。`localStorage` の `slideEditor_cloudStorage_v1` が `{ provider, accountHint, folders: { <permissionId>: <folderId> } }` の形で、**トークン文字列が localStorage のどのキーにも含まれない**。「切断」でこのキーが丸ごと消える
- [x] ローカルプロジェクトを「☁️ アップロード」→ 疑似 Drive に `名前.html` が 1 件、`parents` がフォルダ、`appProperties.slideEditor = 'project'`、本文の `images/` 参照が data URI になっている。ローカル行に「☁️ Drive 同期: …」
- [x] もう一度アップロード → `PATCH` で同じ `fileId`、ファイル数は増えない。疑似 Drive 側の `modifiedTime` を進めてからアップロード → 競合の `confirm` が出る
- [x] Drive 一覧の「開く」→ 確認ダイアログで**キャンセル**すると localStorage（本文・一覧・リンク）とエディタがすべて不変。OK すると既存ローカルのリンクがあればその本文が差し替わり、なければ新規ローカルが作られ、エディタの内容が差し替わりモーダルが閉じる。リンク済みローカルを同期後に「上書き」してから開くと、確認文に「最終同期より後に…変更があります」が含まれる
- [x] 疑似 Drive に 150 件入れた状態で一覧が 150 件表示され、2 ページ目にある名前と同名のプロジェクトをアップロードすると同名確認が出る
- [x] 本文キーの `setItem` を throw させた状態（`Storage.prototype.setItem` を差し替え）で「現在の内容を Drive に保存」→ アラートが出て疑似 Drive にファイルが増えない。「新規保存」も「保存しました」が出ず一覧に増えない
- [x] 一覧キーの `setItem` だけを throw させた状態で、リンク済みローカルに対して Drive の「開く」→ OK → アラートが出て、ローカル本文は旧本文のまま、リンクも一覧も不変、エディタも不変（部分成功がない）。同じ状態で「上書き」→ アラート、本文は旧本文のまま
- [x] 一覧キーの `setItem` だけを throw させた状態で未リンクのローカルを「☁️ アップロード」→ 疑似 Drive にファイルが 1 件でき、`link_not_saved` のアラート、ローカル行に「⚠️ Drive リンク未保存」と「🔁 リンクを再試行」。`setItem` を元に戻して「再試行」→ バッジが「☁️ Drive 同期: …」に変わり一覧に `cloud` が入る。再試行の前にもう一度「☁️ アップロード」→ 疑似 Drive のファイル数が増えず同じ `fileId` が `PATCH` される。再試行せずにリロード → バッジが消え、Drive から「開く」と別のローカルプロジェクトができる（アラート文言どおり）
- [x] アカウント切り替え（疑似 Drive を 2 アカウント分用意し、スタブ GIS が返すトークンで `about` の `permissionId` と見えるファイルを切り替える）: A で アップロード → 切断 → B で接続 → ローカル行が「別アカウント（a@…）の Drive にリンク」になる。B で「☁️ アップロード」→ 別アカウントの確認 → OK → B の疑似 Drive に新規ファイル、リンクが B に置き換わる。A でリンク保存に失敗させて `pendingLinks` を作り → B に切り替え → 「🔁 リンクを再試行」が無効で a@… の注記、A に戻すと有効になり再試行が成功する
- [x] 重複防止（2.11 の優先順位）: 保存済みリンク A のプロジェクトを B で「☁️ アップロード」→ 確認 OK → B に新規作成 → このとき一覧キーを throw させてリンク保存を失敗させる（保存済みは A のまま、`pendingLinks` に B）→ `setItem` を戻してもう一度「☁️ アップロード」→ **確認は出ず**、B の疑似 Drive のファイル数が増えず、同じ `fileId` に `PATCH`、`cloud` が B に置き換わる
- [x] 「Drive から削除」→ `trashed: true` の `PATCH`、一覧から消え、ローカルの `cloud` が外れる（ローカル本文は残る）
- [x] 401 を 1 回返す疑似 Drive で、再取得して成功する（`initTokenClient` のコールバックが 2 回呼ばれる）。常に 401 ならエラー表示して `disconnected`
- [x] リンク済み（A）のプロジェクトを A で「☁️ アップロード」中に、疑似 Drive が `getFile()` に 401 を返し、スタブ GIS が次に **B のトークン**を返す → `account_changed` の文言が出て、疑似 Drive に `PATCH` / `POST` が届かず A・B どちらのファイル数も変わらず、ローカルのリンクは A のまま、接続表示が b@… に変わりローカル行が「別アカウント（a@…）」になる。その状態でもう一度「☁️ アップロード」→ 2.11 の別アカウント確認が出る（404 の「削除された可能性」は出ない）
- [x] 「切断」→ `revoke` が呼ばれ、キャッシュが消え、ローカルの `cloud` は残る
- [x] クライアント ID が空のビルド（`NEXT_PUBLIC_GOOGLE_CLIENT_ID` 未設定）でタブが「未設定」表示になり、他のタブ・機能は従来どおり

実機 Chrome（Windows、本物の Google アカウント。Phase 0 完了後）:

- [x] 初回「接続」で Google の同意画面（アプリ名・`drive.file` の説明「このアプリで作成したファイルの表示、編集、作成、削除」）が出て、接続後にメールアドレスが表示される
      （2026-11-23 実機 Chrome / Windows、開発用プロジェクト `slide-editor-dev`・公開ステータス「テスト」で確認: 接続後に「☁️ 接続中: <メール>」が表示され、一覧は「Drive にまだファイルはありません」）
- [x] マイドライブに「スライドエディタ」フォルダができ、アップロードした `名前.html` を Drive からダウンロードしてテキストエディタで見ると、エディタ本文と同じソースで `images/` 参照だけが data URI になっている（`<link … slide-styles.css>` が残り、`/vendor/` のスクリプト注入がない）
      （2026-11-23 実機で確認: 「現在の内容を Drive に保存」から `docs/all-features-template.html` の内容をアップロード → マイドライブ › スライドエディタ に `新しいスライド 2026/11/23 10:44:26.html`（27KB）、ローカル行に「☁️ Drive 同期: 2026/11/23 10:47:34」。ダウンロードした HTML はテンプレートと data URI 以外が完全一致（`slide-styles.css` のリンク 1、`/vendor/` 0、`<script>` 8 = テンプレートと同数、スライド 51 枚）。Drive 上のファイル名に `/` と `:` が含まれるため、Windows へのダウンロード時はブラウザが `_` に置き換える。ユーザー判断でファイル名はプロジェクト名そのまま（置換なし）で確定）
- [x] **往復の無損失（本文と画像）**: 画像・グラフ・数式・コード・表・分割スライドを含むデッキ（`docs/all-features-template.html` + 画像挿入）をアップロードし、別のブラウザプロファイルで「開く」→ エディタ本文が `images/` → data URI の差分だけで一致し、画像・グラフ・数式・コードがプレビューで欠けずに描画される（2026-11-23 実機確認: シークレットウィンドウで「開く」→ 画像を含めて復元を確認。ソース同一性は DL した HTML の比較で確認済み）
- [x] **表示は読み込み先の設定に従う**: 読み込み先のスライドサイズ・デザインテンプレートを元の端末と同じにすればプレビュー・プレゼンテーションモード・PDF（1 枚）の見た目が一致し、違う設定にすれば読み込み先の設定で描画される（設定は同期されない。これは仕様どおり）（2026-11-25 実機確認: Drive から開いたデッキが、開いた側のスライドサイズ・テンプレート設定で描画されることを確認）
- [ ] （任意・未実施。ヘッドレスで A/B 2 アカウントの切り替え・別アカウント表示・新規作成を検証済み）2 つの Google アカウントを持っている場合: A でアップロード → 切断 → B で接続 → ローカル行に「別アカウント（A のメール）」と出て、B の一覧には A のファイルが出ない。B で「☁️ アップロード」→ 確認 → B のマイドライブに新規作成される
- [x] 別のブラウザプロファイル（または別 PC）で同じアカウントを接続 → 一覧に同じファイルが見え、「開く」で同じ内容が復元される（画像も）。そちらで上書き → 元のブラウザでアップロードすると競合の確認が出る（2026-11-23 実機確認: シークレットウィンドウで同じアカウントを接続 → 同じファイルが一覧に表示、「開く」で画像も復元。双方で編集してアップロード → 競合確認ダイアログの表示を確認）
- [x] Drive の UI でファイルをゴミ箱に入れてからアップロード → 「見つかりません」の確認 → 新規作成で再リンク（2026-11-24 実機確認: 初回は競合確認が出る不具合を検出 → `trashed` 判定を追加後に再確認し、「見つかりません（削除された可能性があります）。新しいファイルとしてアップロードしますか？」→ OK → Drive の「スライドエディタ」フォルダに新ファイル 1 件、ローカル行の Drive 同期が更新されることを確認）
- [x] 同意画面を閉じる → `consent_denied` の文言（2026-11-25 実機確認: アカウント選択画面を × で閉じる →「Google アカウントの接続がキャンセルされました」→ 再度「接続」でアカウント選択が開き復帰。あわせて、キャンセル等の想定内エラーで `console.error` を出していたのを `console.warn` に変更（Next 開発オーバーレイの「1 Issue」対策、挙動の変更なし）。ポップアップブロックは実機では再現不能: 2026-11-25 に Chrome のサイト設定で `http://localhost:8280` を「許可しない」にしても接続ポップアップは開いた。Chrome のブロックはクリック由来のポップアップを止めない仕様のため。`popup_blocked` の文言はヘッドレスの GIS スタブ（`popup_failed_to_open`）で確認済みとし、実機は拡張機能等で止まる環境向けの保険として扱う）
- [x] myaccount.google.com → セキュリティ → 第三者のアプリ からアクセス権を削除したあとに操作 → 再取得が失敗し「再度接続してください」。再接続で復帰（2026-11-25 実機確認: 削除後に「☁️ アップロード」→ 401 → トークン破棄 → 再取得で Google の再同意ウィンドウが開く。× で閉じると「Google Drive との接続が切れました。再度接続してください」と未接続表示。再接続 → 「このアプリは Google で確認されていません」（同意画面がテスト公開のため）→ 続行 → 権限付与 → 「Google Drive に接続しました」で一覧が復帰。あわせて一覧のサイズ表示を 1MB 未満は KB に変更（3KB が「0.00MB」と出ていた）
- [ ] （任意・未実施。非対話再取得の経路はアクセス権削除後の再接続で通過済み）1 時間以上放置してから操作 → 非対話で再取得され、ポップアップは一瞬（またはなし）で成功する
- [x] オフライン（DevTools の Offline）→ `offline` の文言、オンライン復帰後に成功（2026-11-25 実機確認: DevTools を Offline にして操作 →「オフラインのため Google Drive に接続できません」（モーダルを開き直したため未接続表示に戻り、その欄に表示）。スロットリングなしに戻して再接続 → アップロード成功、Network に about / files?q（フォルダ検索・一覧）/ files?uploadType / 一覧更新がすべて 200。補足: オフライン中に「現在の内容を Drive に保存」を試すと、設計どおりローカル保存だけ成功して未リンクのローカルプロジェクトが残る。復帰後に同じ操作をするとローカルがもう 1 件できるが、これは「新規保存」と同じ挙動で、不要な方は削除すればよい）
- [x] 画像を多く入れて上限超のデッキ → `too_large` の文言（「上限（5MB）」と送信サイズ付き）、`fetch` が送られない（2026-11-25 実機確認: 画像は localStorage の文字数上限（Chrome 約 524 万字、data URI は 1 字 = 1 バイト）に先に当たるため、日本語本文のみ約 190 万字 = UTF-8 5.29MB のデッキ `test-over-5mb.html`（リポジトリ直下、コミット対象外）で確認。「このアプリのアップロード上限（送信データ全体 5MB）を超えています（送信サイズ 5.29MB）。画像を小さくするか枚数を減らしてください」が表示され、Network には一覧取得だけで `uploadType=multipart` の要求なし。ユーザー指摘: ローカル行の「☁️ アップロード」ではタブが切り替わらずエラーに気づきにくい → エラー表示をタブ直下（両タブ共通）に移動）。`uploadType=resumable` の `Location` ヘッダー確認（2.5 案 B の採否）は今回のリリースに不要なため省略（案 B 着手時に実施）
- [x] 日本語・記号・スペースを含むプロジェクト名が Drive 上で同名になり、開いたとき同じ名前に戻る（2026-11-25 実機確認: 「テスト：企画/案 (v2) #1」→ Drive 上「テスト：企画/案 (v2) #1.html」（Drive の Web 画面でも同名）→ ローカル行を削除 → Drive の「開く」→ 「現在のエディタ内容は失われます。「…html」を読み込みますか？」→ ローカルに「テスト：企画/案 (v2) #1」としてリンク付きで復元）
- [x] ローカルの「削除」でリンク済みを削除 → 確認文に「Drive 上のファイルは残ります」、Drive 側は残る（2026-11-25 実機確認: 確認文「プロジェクト「…」を削除しますか？（元に戻せません）（Google Drive 上のファイルは残ります）」→ OK → ローカル行が消え、Drive タブの一覧にファイルは残りリンク注記だけ消える。Drive の Web 画面でもファイルが残っていることを確認。一覧のサイズが「3KB」表示になっていることも確認）
- [x] タブ「このブラウザ」の既存操作（新規保存・上書き・バージョン・履歴・開く・削除）が従来どおり。自動保存・復元・PDF・PowerPoint・プレビューに変化がない（2026-11-25 実機確認: 新規保存・開く・削除は他項目の中で複数回確認。上書き・バージョン保存・履歴・自動保存・PDF 出力・PowerPoint 出力・プレビューも従来どおり動作）
- [x] 本番ビルド（GitHub Actions、Secrets に `NEXT_PUBLIC_GOOGLE_CLIENT_ID` 設定後）の本番オリジンで接続できる。Secrets 未設定のビルドでは「未設定」表示でビルドは成功する（2026-11-28: PR #4 マージ → Actions 成功 → 本番バンドルに本番用クライアント ID を確認、`/privacy/` `/terms/` が 200。初回接続は「アクセスが拒否されました」= 本番プロジェクトで Drive API が未有効だったため。有効化後に接続成功。Secrets 未設定の「未設定」表示はヘッドレス検証で確認済み）

### Phase 3: ドキュメント・タスク整理

- [x] `README.md` に「☁️ Google Drive 連携」（できること、`drive.file` の範囲、外部接続はタブを開いたときだけ、同時編集の残存リスクと Drive の「版を管理」での復元、設定手順へのリンク。Drive 上のファイルは**エディタで開くためのソース**で、ブラウザで直接開いてもスタイルが当たらないこと、同期されるのは本文と画像でスライドサイズ・デザインテンプレート等の設定は端末ごとであることを明記）
- [x] `docs/GOOGLE_DRIVE_SETUP.md` を Phase 0 の実際の画面に合わせて確定（開発用・本番用の 2 プロジェクト構成、それぞれの同意画面・生成元・ID の置き場所）（2026-11-28: 新 UI のブランディング必須項目（ホームページ・プライバシーポリシー・利用規約 URL・承認済みドメイン）を追記して確定。ユーザーからの食い違い指摘はこの 1 点）
- [x] `WELLBEING_EVALUATION.md` の「クラウドストレージ連携」を ✅ にし、Phase 5 を「完了」に（2026-11-22 実装時に反映済み）
- [x] Notion の SEN-9 を Done にする（PR マージ・deploy 成功後）（2026-11-28 完了、完了メモを記載）

---

## 6. リスクと対策

| リスク | 影響 | 対策 |
|---|---|---|
| GIS スクリプトを外部（Google）から読み込む | 広告ブロッカー・社内プロキシで読めない環境では接続できない。CDN ローカル化の方針と逆行する | Google が自サイト配信を必須としており回避不能。読み込みは**クラウドタブを開いたときだけ**にして他機能から隔離し、失敗は `gis_load_failed` の文言で止める。README に明記 |
| アクセストークンの扱い | 漏えいすると本人の Drive のアプリ作成ファイルを操作できる | メモリにだけ保持し localStorage に書かない。スコープは `drive.file` に限定。ログに出さない。ヘッドレスで localStorage にトークンが含まれないことを確認 |
| トークンは約 1 時間で失効 | 放置後の操作が 401 で失敗する | `withAuth` で非対話再取得 → 1 回リトライ。失敗時は `disconnected` にして再接続ボタンへ。自動同期を入れないので、失敗はユーザーの操作直後に見える |
| 別端末で更新したファイルを古い内容で上書き | データ損失 | アップロード前に `modifiedTime` を比較し、リモートが新しければ確認。確認ダイアログを挟んだときは OK 後に再確認して送信直前の状態で判定する |
| 確認と送信の間（連続する 2 リクエストの往復）に別端末が書き込む | その変更を確認なしで上書きする。Drive API v3 に条件付き更新（ETag / `If-Match`）がないため完全には防げない | 残存リスクとして 2.4・README に明記。上書き前の内容は Drive の「版を管理」（30 日 / 100 版）から復元できる。将来は `revisions.list` による事後検知（2.4 案 B） |
| 「開く」の確認でキャンセルしたのにローカルが書き換わる | 保存済みプロジェクトの本文が意図せず置き換わる | ダウンロード本文はメモリに保持し、確認 OK のあと `commitCloudOpen()` で初めて `saveProject()` する（2.4）。Node・ヘッドレスでキャンセル後の localStorage 不変を確認 |
| リンク済みローカルに同期後の変更があるのに Drive の内容で上書き | このブラウザだけで保存した変更が消える | `updatedAt > syncedAt` のとき確認文にその旨を足す。退避は「📌 バージョン保存」で可能 |
| `saveProject()` が容量不足で本文を保存できないまま成功扱いになる | 本文がないプロジェクトを Drive に送る／Drive の内容を書けていないのにリンクを付ける | 2.10 で例外化し、一覧を巻き戻す。クラウド側は成功時だけ次へ進む |
| 上書き保存で本文は書けたが一覧の保存に失敗する | 本文だけ新しく、一覧の `updatedAt` / `cloud` は古い不整合 | 書く前に旧本文を保持し、一覧の失敗時に本文を書き戻す（2.10）。書き戻しも失敗したら別文言で知らせ「📜 履歴」へ誘導。Node で旧本文に戻ることを確認 |
| 「開く」の確定で本文は書けたがリンクだけ保存に失敗する | Drive の内容に置き換わったのにリンクがない部分成功 | リンクを別書きにせず `saveProject(…, { cloud })` の 1 回の一覧書き込みに含める。失敗は本文も巻き戻るので部分成功が起きない（2.10）。アップロード後の `updateProjectCloudLink()` 失敗は下記 |
| 操作の途中でトークン再取得が別アカウントのトークンを返す | A のリンクで組み立てた操作が B のトークンで続き、404 を「削除された可能性」と誤判定して B に新規作成し A のリンクを上書きする | `withAuth` が再取得ごとに `about.get` で `user.id` を照合し、操作開始時と違えば `fn` を再実行せず `account_changed` で中止（2.11 / 4.3）。Node で「再実行なし」を、ヘッドレスで「Drive に書き込みが届かない」を確認 |
| 別の Google アカウントに接続し直したあとで、前のアカウントのリンクや `pendingLinks` を使ってしまう | B のローカルに A のファイル ID が保存される／A へのリンクが黙って B の新規ファイルで上書きされる／404 を「削除された」と誤案内する | リンクと `pendingLinks` に `accountId`（`permissionId`）を持たせ、再試行・アップロード・表示のすべてで接続中の `user.id` と照合する（2.11）。不一致の再試行は無効化、不一致のアップロードは確認のうえ新規作成。Node・ヘッドレスで A → B の切り替えを確認 |
| 保存済みリンクが A のまま B へのアップロードだけ成功しリンク保存に失敗 → 再アップロードで B にファイルが重複 | 同名ファイルが B の Drive に 2 つできる | `resolveEffectiveLink()` で接続中アカウントに一致する `pendingLinks` を保存済みリンクより優先し、B のファイルへ `PATCH` する（2.11）。Node・ヘッドレスで重複しないことを確認 |
| アップロードは成功したがリンク情報の保存に失敗する | ローカルは未リンクのまま。「開く」で復旧しようとすると別のローカルプロジェクトができる。再アップロードすると同名ファイルが増える | 成功したリンクを `pendingLinks`（メモリ）に保持し、ローカル行に「🔁 リンクを再試行」を出す。再アップロードは `pendingLinks` のリンクを実効リンクにして同じ `fileId` に `PATCH`。アラート文言で「開くと別プロジェクトになる」と明示。リロードで `pendingLinks` が消える点は文言どおりの挙動（2.10） |
| Drive のファイルが 100 件を超える | 一覧から欠け、同名確認を取りこぼす | `nextPageToken` で全ページを取得する。Node・ヘッドレスで 150 件を確認 |
| Drive 上のファイルをブラウザで直接開いてもスタイルが当たらない | 「Drive で開けばスライドが見える」と期待したユーザーが戸惑う | 保存するのはエディタ用ソース（2.3 案 A）であり、単体表示は要件外。README に「エディタで開くためのファイル」と明記し、表示用の書き出しは別タスク（2.9 (0)）として案内 |
| ソースを保存するつもりがプレビュー処理後の HTML を送ってしまう | 読み戻しで `<style>` / `<script>` が二重注入され、テンプレート変更が効かなくなる | `prepareHtmlForCloud()` は `applyStoredImagesToHtml()` だけを呼ぶ。Node で「`<link … slide-styles.css>` が残る」「`/vendor/` を含まない」「`<script>` の数が元と同じ」を確認 |
| 送信データが 5MB を超えるデッキをアップロードできない | 画像が多いデッキはクラウド保存できない | 送信前にバイト数で判定して明示エラー。実機で `Location` ヘッダーが読めることを確認でき次第、分割アップロード（2.5 案 B）を追加 |
| `images/` 参照のインライン化で本文が肥大する | 5MB 超に達しやすい | プレビューと同じ変換で新規の肥大はない（画像サイズそのまま）。将来の分割アップロードで解消 |
| 「開く」でローカルプロジェクトの本文を上書きする | リンク済みローカルの未アップロード変更が消える | 「開く」の前に既存と同じ確認を出し、Drive 一覧の行にリンク先ローカル名を表示する。ローカルの「📌 バージョン保存」で退避できる |
| 開発用と本番用の OAuth 設定を 1 つのプロジェクトで共用する | 本番の同意画面を「本番」に公開した状態で localhost 生成元が残る、テストユーザーの変更が本番に影響する、といった Google の本番化ガイドに反する構成になる | 開発用・本番用でプロジェクトとクライアント ID を分け、`.env.local` と GitHub Secrets に別の ID を置く（2.7）。`docs/GOOGLE_DRIVE_SETUP.md` を 2 列構成にする |
| Google Cloud の同意画面が「テスト」ステータスのまま | テストユーザー以外が接続できない（本番公開時） | `docs/GOOGLE_DRIVE_SETUP.md` に「本番に公開」の手順を書く。`drive.file` は非機密で審査不要 |
| 承認済みの JavaScript 生成元の不一致 | ポップアップ内に「エラー 400: origin_mismatch」が出て接続できない | dev（`localhost:3000` / `localhost:8280`）と本番の 3 つを登録する手順を明記。IP アドレスでのアクセスは不可と注記 |
| ポップアップブロッカー | 「接続」が無反応に見える | すべての対話的トークン取得をボタンの `onClick` 起点にし、非対話の自動再接続はタブを開いた直後の 1 回だけ。失敗は `popup_blocked` の文言 |
| 将来 COOP ヘッダーを足したとき GIS が壊れる | ポップアップとの通信が切れる | 本書と README に「`Cross-Origin-Opener-Policy: same-origin` は設定しない（`same-origin-allow-popups` なら可）」と注記 |
| `ProjectMeta` の形式変更 | 既存の一覧が読めなくなる | `cloud` は任意フィールドで、読み込みフィルタは変えない。Node で旧形式の読み込みを確認 |
| `convertStorageImagesToDataURI` の分離 | プレビュー・PDF・PowerPoint の画像解決が変わる | 純粋関数 + 同名ラッパーで呼び出し側は無変更。Node で新旧の出力一致を確認 |
| Drive の API 使用量上限 | 多人数で使うとクォータ超過（403） | 呼び出しはユーザー操作ごとに数リクエストで、既定クォータに個人利用で到達することはない。超えた場合は `forbidden` の文言で止める |

---

## 7. 影響範囲（変更しないもの）

- 自動保存・復元（`useAutoSave`）、バージョン履歴、画像ストレージの保存形式とキー
- プレビュー・PDF・PowerPoint の画像解決（`convertStorageImagesToDataURI` の呼び出しと結果）
- メニュー構成（「📁 プロジェクト管理」ボタンはそのまま。新しいメニュー項目は増やさない）
- `lambda/` と AI 生成の設定・通信
- ページ初期表示時のネットワーク（Google への接続はクラウドタブを開いたときだけ）

---

## 8. 工数見積

| フェーズ | 目安 |
|---|---|
| Phase 0（ユーザー作業: Google Cloud 設定） | 0.5h |
| Phase 1 | 6.5h（認証 1.0 / Drive クライアント 1.0 / 同期手順 1.5（2 段階の「開く」・再確認を含む） / `saveProject` 例外化 0.5 / フック 0.5 / UI 1.5 / 設定・ドキュメント 0.5） |
| Phase 2 | 4.0h（Node 1.5 / 疑似 Drive + ヘッドレス 1.5 / 実機 1.0） |
| Phase 3 | 0.5h |

Notion の Effort level「Large」と整合する。

---

## 9. 変更履歴

- 2026-11-28: PR #4 をマージしデプロイ。本番の初回接続で 403（本番用プロジェクトの Google Drive API 未有効）に当たったため、`fromResponse()` が `accessNotConfigured` を見分けて「Google Drive API が…有効になっていません（運営者側の設定）」と言い切るようにし、`docs/GOOGLE_DRIVE_SETUP.md` のトラブルシューティングに追記。
- 2026-11-25: 本番用の同意画面を「本番」に公開するには、Google Auth Platform の「ブランディング」でホームページ・プライバシーポリシー・利用規約の URL が必要と判明（ユーザー指摘）。静的ページ `/privacy/`（`app/privacy/page.tsx`）と `/terms/`（`app/terms/page.tsx`）を追加し、ハンバーガーメニューに「ℹ️ このアプリについて」としてリンクを置いた。`next.config.js` に `trailingSlash: true` を追加し、`privacy/index.html` の形で出力して Nginx の設定に依らず開けるようにした。`docs/GOOGLE_DRIVE_SETUP.md` にブランディングの入力表を追加。
- 2026-11-24: 実機確認で不具合を検出・修正。Drive の UI でゴミ箱に入れたファイルへ「☁️ アップロード」すると、「見つかりません」ではなく競合確認が出ていた（OK するとゴミ箱内のファイルに上書きし、一覧に出ないまま）。原因は Drive v3 の `files.get` がゴミ箱のファイルも 200 で返すこと（404 は完全削除のみ）。`FILE_FIELDS` に `trashed` を追加し、`getFileMeta()` が `trashed: true` を `not_found` に倒すよう修正（2.4・2.7 を追記）。疑似 Drive も実 API に合わせてゴミ箱のファイルを 200 で返すよう変更し、Node 28 件・ヘッドレス 68 件がすべて成功。実機の再確認は未了。
- 2026-11-22: レビュー完了を受けて `feature_SEN-9` を作成し Phase 1 を実装、`npx tsc --noEmit` 通過。Node 単体検証 27 件・ヘッドレス検証 65 件がすべて成功（Phase 2 の Node / ヘッドレス項目をチェック）。
  実装上の小さな差分: `CloudStorageProvider` の各メソッドは `token` を第 1 引数に取り（認可は `googleDriveAuth` + `authGuard` が担当）、`uploadFile` は `accountId` も受けてアカウント別フォルダを解決する。`formatMB` / `byteLength` は `cloudStorageConfig.ts` に置いた。
  ヘッドレス検証中に見つかった事項: 初回訪問のチュートリアルオーバーレイがメニューを覆う（ハーネス側で完了状態を seed）、`page.reload` で自動保存の `beforeunload` 確認が出る（ハーネス側で無視）。アプリ側の不具合は見つからなかった。
- 2026-11-22: 10 回目レビュー反映（文言 1 件）。`too_large` の文言を「Google Drive への 1 回のアップロード上限（5MB）」から「このアプリのアップロード上限（送信データ全体 5MB）」に変更し、Google 側の上限ではなくアプリ独自の判定であることを利用者にも明確にした（2.5 / 2.8）。
- 2026-11-22: 9 回目レビュー反映（1 件）。2.5 冒頭の「Drive API の 1 リクエスト本文の上限」「HTML 単体のサイズがそのまま制限」という説明が後段と矛盾していたため、「Google の仕様は 5MB 以下のファイルが対象。本計画は安全側のアプリ側制限として multipart 本文全体を 5MB 以下にする。実際の制限は HTML 単体ではなく multipart 本文全体」に書き換えた。
- 2026-11-22: 8 回目レビュー反映（2 件）。
  (1) 要件を「本文と画像を損失なく復元し、表示は読み込み先の設定（スライドサイズ・デザインテンプレート）に従う」に絞った。設定は同期しない方針と矛盾していた「見た目が完全に一致」を削除し、実機確認を「本文一致 + 画像等が欠けない」と「同じ設定なら見た目一致、違う設定なら読み込み先に従う」に分けた。README にも同期範囲を明記。
  (2) 5MB 判定を「実際に送る multipart 本文全体（メタデータ + 境界 + HTML）のバイト数 ≤ 5MB」のアプリ側判定に変更（`GoogleDriveProvider.uploadFile()` 内、`fetch` 前）。16KB の余裕と「4.98MB」表示を廃止し、Drive の仕様（5MB 以下のファイル）とアプリ側判定を区別して説明するよう 2.5 / 2.8 / README の記述を修正。Node の検証をメタデータ込みの境界に変更。
- 2026-11-22: 7 回目レビュー反映（3 件）。
  (1) 「単体で開ける自己完結 HTML」を要件から外し、保存形式を「エディタ用ソース HTML（画像参照のみインライン化）」に確定（2.3 に案 A〜D の比較を追加）。
  テンプレートが参照する `css/slide-styles.css` と、プレビュー処理が注入するグラフ・数式・コードのスクリプトはソースに含まれず、開いた側のエディタが再生成する。プレビュー処理後の HTML を保存すると読み戻しで二重注入・テンプレート固定になるため不採用。
  表示用の自己完結 HTML の書き出しは別タスク（2.9 (0)）。要件を「往復の無損失」に置き換え、Node（ソースが保たれる）・実機（全機能デッキを別プロファイルで開いて見た目一致）の検証項目に差し替え。
  (2) Google の本番化ガイドに沿って、開発用と本番用で Google Cloud プロジェクトと OAuth クライアント ID を分ける構成に変更（2.7 の表、Phase 0、リスク表、`GOOGLE_DRIVE_SETUP.md` の構成）。
  (3) `too_large` の文言を実際の判定値（`MULTIPART_LIMIT_BYTES` = 5MB − 16KB ≒ 4.98MB）から計算して表示するよう修正し、「5MB」固定文字列を含まないことを Node の検証項目に追加。
- 2026-10-29: 6 回目レビュー反映（2 件）。
  (1) トークン再取得でアカウントが変わった場合に進行中の操作を中止するルールを追加。`withAuth(fn, expectedAccountId)` の中身を `lib/cloudStorage/authGuard.ts` の `runWithAccountGuard()` として定義し、再取得のたびに `about.get` で照合、違えば `fn` を再実行せず `account_changed`（localStorage には書かない）。Node（再実行なし）・ヘッドレス（Drive に書き込みが届かない、次の操作で別アカウント確認が出る）の検証を追加。
  (2) 4.2 のアップロード後のリンク生成例に `accountId: deps.user.id` / `accountEmail: deps.user.email` を追加し、新規・PATCH・再作成・`link_not_saved` のすべてで入ることを Node の検証項目にした。
- 2026-10-29: 5 回目レビュー反映（3 件）。
  (1) 実効リンクの優先順位を `resolveEffectiveLink()` として定義: 接続中アカウントに一致する `pendingLinks` → 同アカウントの保存済みリンク → 別アカウントの保存済み（確認のうえ未リンク扱い）→ 未リンク。保存済みが A のまま B へのアップロード成功・リンク保存失敗のあと再アップロードしても B のファイルへ `PATCH` し重複しない。Node・ヘッドレスに検証を追加。
  (2) `prepareCloudOpen(provider, file, user)` が接続中アカウントを `CloudOpenPlan.account` に捕捉し、`commitCloudOpen(plan, currentUser)` がそれをリンクに書く。確定時にアカウントが変わっていれば `account_changed` で何も書かない。`uploadProjectToCloud()` の `deps` にも `user` / `effectiveLink` を追加。
  (3) キャッシュ `slideEditor_cloudStorage_v1` の形式を `{ provider, accountHint?, folders: { [accountId]: folderId } }` に統一し、切断時はキー全体を削除。接続中のトークン再取得で別アカウントに切り替わり得るため、新しいトークンのたびに `about.get` で `user.id` を確認し、変化はアカウント切り替えとして扱う。
- 2026-10-29: 4 回目レビュー反映（1 件）。リンクと `pendingLinks` が Google アカウントに紐づいていなかったため 2.11 を新設。
  `about.get` の `user.permissionId` を `CloudUser.id` とし、`ProjectCloudLink.accountId` / `accountEmail` に保存。再試行は同一アカウント接続中のみ有効（不一致はボタン無効 + 接続し直すアカウントを表示）、
  リンク済みのアップロードは `getFile()` の前にアカウントを照合し、不一致なら確認のうえ新規作成してリンクを置き換える（404 の「削除された可能性」は同一アカウントのときだけ）。
  ローカル行の表示を一致／不一致／未接続の 3 パターンに分け、`folderId` のキャッシュもアカウントごとに。2.4 / 2.6 / 2.10 / 4.1 / 4.3 / 4.4 / Phase 1・2 / リスク表を更新。
- 2026-10-28: 3 回目レビュー反映（1 件）。アップロード成功後にリンク保存だけ失敗したときの案内「開くとリンクされる」は誤り（`findProjectByCloudFile()` が元のローカルを見つけられず別プロジェクトになる）だったため削除。
  代わりに `uploadProjectToCloud()` が `link_not_saved` にリンク情報を添えて投げ、フックが `pendingLinks`（メモリ）に保持して、ローカル行の「🔁 リンクを再試行」で既存プロジェクトへ `updateProjectCloudLink()` をやり直せる復旧手順を定義。
  再アップロードは `pendingLinks` のリンクを実効リンクにして同じ `fileId` に `PATCH` し、同名ファイルを増やさない。アラートに「再試行せずに開くと別のローカルプロジェクトとして保存される」と明記。2.8 / 4.2 / 4.3 / 4.4 / Phase 1・2 / リスク表を更新。
- 2026-10-28: 2 回目レビュー反映（2 件）。
  (1) 上書き保存で一覧の保存に失敗したとき、本文だけ新しくなるケースを 2.10 で定義: 書く前に旧本文を保持し、一覧の失敗時に新規なら本文キーを削除、上書きなら旧本文を書き戻す。書き戻しも失敗した場合の文言を分け、Node・ヘッドレスの検証項目を追加。
  (2) 「開く」の確定でリンクだけ失敗する部分成功をなくすため、`saveProject()` に `options.cloud` を足して本文とリンクを 1 回の一覧書き込みで保存する方式に変更（`commitCloudOpen()` は `saveProject` を 1 回呼ぶだけ）。アップロード後の `updateProjectCloudLink()` 失敗は「Drive には保存済み、開き直せばリンクされる」と案内。
- 2026-10-28: 1 回目レビュー反映（5 件）。
  (1) 「開く」を prepare（ダウンロードしてメモリ保持、localStorage 不変）→ 確認 → commit（`saveProject` + リンク）の 2 段階にし、キャンセルで何も変わらないようにした。確認文に「エディタ内容が失われる」「ローカルの保存内容も置き換える」「最終同期より後のローカル変更がある（`updatedAt > syncedAt`）」を状況に応じて含める。
  (2) Drive API v3 には ETag / `If-Match` がなく条件付き更新ができないことを 2.4 に明記。確認ダイアログを挟んだときは OK 後に再 `getFile()` して送信直前で判定し、残るリスクと Drive「版を管理」での復元を仕様・README に書く。`revisions.list` による事後検知は将来候補。
  (3) 保証する要件を「Drive からダウンロードしてブラウザで開ける」までにし、Drive 内プレビューの描画は要件から外した（実機で確認できた場合だけ README に補足）。
  (4) 一覧は `nextPageToken` で全ページ取得。同名確認・リンク表示は全件に対して行う。Node・ヘッドレスに 150 件のケースを追加。
  (5) `saveProject()` が本文保存の失敗を握りつぶす既存不具合を 2.10 として修正対象に追加（一覧を巻き戻して例外）。クラウド側は保存成功時だけアップロード／リンクに進む。
- 2026-10-28: 質問への回答を反映。2.5 の 5MB が「1 リクエストの本文上限」であり Drive の容量やファイルサイズ上限ではないことを明記。
- 2026-10-28: 初版。連携先は Google Drive（GIS トークン + Drive REST v3 を `fetch`、スコープ `drive.file`、サーバーなし）。
  保存形式は専用フォルダ内の自己完結 HTML（画像インライン化）、ローカルプロジェクトと 1 対 1 にリンク、手動同期で上書き前に `modifiedTime` を比較。
  事前確認: GIS スクリプト（`initTokenClient` / `requestAccessToken` / `revoke` を含む）の取得と、Drive アップロード API の CORS プリフライト（`localhost:3000` 許可、PATCH / POST / PUT、`authorization` ヘッダー）をコンテナから確認。
  分割アップロード（5MB 超）は `Location` ヘッダーの CORS 公開を認証なしで確認できなかったため保留とし、Phase 2 の実機確認項目に入れた。
