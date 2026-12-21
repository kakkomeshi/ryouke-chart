# 仕様・設計書(リョ受けカプ診断チャート)

> **このファイルの目的**: 機能追加・修正の前にここを読み、必要な箇所だけコードを開く(コード全体を読まないため)。
> 詳細な運用手順(シートの書き方・公開手順)は `README.md`。ここには「どこに何があるか」「守るべき挙動・制約」を書く。
> **コードを変えたら、該当する節もこのファイルで更新すること。**

## 1. 概要

- 『テニスの王子様』リョーマ受けカプの診断ジョークアプリ(非公式二次創作)。
- 構成: 静的サイト(ビルドなし)。`index.html` + Vue 3(`vendor/` に同梱、Options API)+ `app.js` + CSS。GitHub Pages(`main`)で公開。
- データ: Googleスプレッドシート(公開CSV)を実行時に取得。失敗時はリポジトリ内JSONへフォールバック。
- ファイル規模: `app.js` 約26KB(約600行)、`index.html` 約10KB、`styles.css` 約9KB。**大半の変更は `app.js` の該当メソッドと `index.html` の該当ブロックだけで済む。**

## 2. ファイル一覧

| ファイル | 役割 |
| --- | --- |
| `vendor/vue.global.prod.js` | Vue 3.5.47(同梱。CDNは使わない。CSPの `script-src 'self'` 前提) |
| `index.html` | 全画面のテンプレート(Vue。下記「画面」参照)、OGP、フッター |
| `app.js` | CSV読込・パース、診断ロジック、画面状態、画像ふち色取得 |
| `styles.css` | 見た目。冒頭 `:root` に色変数、回答色は後半の2つ目の `:root`(`--yes/--no/--neutral`) |
| `animation.css` | `.slide-in-left/right`(画面切替)、`.fade-in` |
| `code.json` | `{types:{コード:カプ名}}` 39件。コードは英大文字3文字(例 `RYG`=リョガリョ) |
| `question.json` | フォールバック: `{questions:[{question, options:[{answer, includedTypes:[code]}]}]}` 21問 |
| `captions.json` | フォールバック: `{captions:{code:{caption, recommendStory, data, bgColor}}}` 39件 |
| `img/コード.png` | カプのイラスト(透過PNG・外周に縁取りあり)。無くても動く |
| `ogp.jpg`(1200×630) / `favicon.png` | SNSカード / タブアイコン |
| `robots.txt` | 検索エンジン除け(全クローラー拒否)。`index.html`/`admin.html` の `<meta name="robots" content="noindex, nofollow">` と併用 |
| `docs/sheet-save.gs` | 管理画面の保存用 Apps Script(シート側に設置。変更したら再デプロイが必要) |

## 3. データ

### 3.1 取得の流れ(`fetchAllData`、`app.js`)
1. `code.json` の `types` を基本のカプ一覧にする。
2. キャプションCSV(`CAPTION_CSV_URL`)を取得。`code` と `カップリング名` 列があれば `types` に**上書き・追加**(シートに行を足すだけでカプ追加可能)。
3. 質問CSV(`QUESTION_CSV_URL`)をパース。失敗したら `question.json` を使う。キャプションも同様に `captions.json` へフォールバック。
4. 結果を `sessionStorage` にキャッシュ(キー `questionData/captionData/typeData` + `_${CACHE_VERSION}`、TTL 5分)。**取得し直したときだけ保存**(期限を延ばさない)。
   - 取得は `FETCH_TIMEOUT_MS`(8秒)でタイムアウト → フォールバックへ。
   - シート由来の値は検証する: code は `CODE_PATTERN`、`bgColor` は `COLOR_PATTERN`(不正なら空)。連想配列の参照は `hasOwn`。
5. 全部失敗したら `loadError=true`(再読み込みボタン。`retryLoad` はキャッシュ削除)。

### 3.2 質問CSV(`parseQuestionCsv`)
- 1行目ヘッダ。列: `質問テキスト, 回答, カプ名...`。3列目以降のヘッダはカプ名(または code)で、`code.json`/types と突き合わせる(未知の列は `console.warn` して無視)。
- 任意列(見出し名で判定。位置は3列目以降ならどこでも可。無くても動く): **`有効`**(質問の1行目。`OFF/0/FALSE/無効/オフ` でその質問を出さない。空欄・ON=出す)、**`ボタン色`**(回答ごと。`#rrggbb` 等。空欄=標準色。不正値は空扱い)。管理画面は `質問テキスト, 回答, 有効, ボタン色, カプ名...` の順で書き出す。
- 質問テキストがある行で新しい質問開始、空欄行は直前の質問の選択肢。セルが `1` のカプが、その回答で**残る**カプ(`includedTypes`)。
- 回答テキストは `はい / いいえ / どちらともいえない`。選択肢ゼロの質問は捨てる。

- OFF の質問は `fetchAllData` で除外(`question.json` の `enabled:false` も同様)。有効な質問が0なら例外→フォールバックJSON。パース結果は `{question, enabled, options:[{answer, includedTypes, color}]}`。
- ボタン色: `answerClass(answer, color)` が色指定ありなら `answer-custom`、`answerStyle(color)` が `--answer-color` / `--answer-text`(明度で白/濃色を自動選択)を渡す。結果画面の「あなたの回答」も同じ色。

### 3.3 キャプションCSV(`parseCaptionCsv`)
列: `カップリング名, code, caption, recommendscene, bgColor, data`(列名は大文字小文字無視)。
- `caption`=おすすめポイント、`recommendscene`=おすすめコンテンツ(改行可、`recommendStory` に格納)、`bgColor`=画像が無い時の予備色、`data`=現在未使用。

### 3.4 `parseCsv`
自前のCSVパーサ(ダブルクォート・セル内改行・BOM対応)。外部ライブラリなし。

## 4. 診断ロジック(`app.js` の Vue `data`/`methods`)

状態: `questions, types, captions, remainingTypes(残り候補), questionHistory[{questIndex, answered, excludedTypes}], nowQuestionIndex, currentQuestionIndex`。

1. `beginQuiz`: 質問シートに列があるカプだけを `remainingTypes` に。`selectRandomQuestion` で最初の質問を**全質問からランダム**。
2. `handleAnswer(option)`: 「どちらともいえない」(`NEUTRAL_ANSWERS`)は絞り込まない。それ以外は `includedTypes` に無いカプを除外し、**実際に除外したものだけ** `excludedTypes` に記録(戻る操作の復元用)。候補が1以下なら `calculateResult`、でなければ `selectNextQuestion`。
3. `selectNextQuestion`: 未出題で、(a)どの選択肢でも候補が0にならない (b)どれかで候補が減る、を満たす質問だけが対象。`expectedRemaining`(回答後の平均残数。小さいほど均等分割)で並べ、上位 `CANDIDATE_POOL_SIZE`(=2)問からランダム。対象ゼロなら終了。
4. `calculateResult`: 候補0→「該当なし」(`resultTypeCode=null`)、複数→ランダムで1つ。
5. `goBack`: 履歴をpopし、直前の `excludedTypes` を `remainingTypes` に復元。
6. 連打防止: `acquireTapLock`(`TAP_LOCK_MS`=400ms)。回答・戻るで使用。
7. `backToTop`: 途中離脱は confirm。`resetQuiz` で全状態初期化。

管理画面(`admin.js`): 質問タブの一覧で質問ごとに ON/OFF(`toggleQuestion`)、回答ごとに「ボタンの色」(空=標準)。回答設定(`toggle(opt, code, q)`)は「はい⇔いいえ自動反転」(`autoInvert`、localStorage `ryoukeChartAdminAutoInvert_v1`、既定OFF)と「いいえを『はい』の反転にそろえる」(`invertNoFromYes`)を持つ。出現確率シミュレーションは OFF の質問を除外する。GAS(`sheet-save.gs`)は先頭2列の見出ししか検証しないので再デプロイ不要。
画像アップロード: カプ編集のプレビュー下のファイル選択(`uploadImage`)→ GAS の `action:"uploadImage"`(`code` は `^[A-Z]{3}$`、PNGマジック確認、1.5MBまで)→ GitHub Contents API で `img/コード.png` を `main` にコミット(→ Pages/FTPで公開)。トークンはGASのスクリプトプロパティ `GITHUB_TOKEN`(Contents: Read and write の fine-grained、対象は本リポジトリのみ。リポジトリには書かない)。GASを変えたので再デプロイが必要。

調整用の定数(`app.js` 冒頭): `CACHE_VERSION`(データ形式を変えたら上げる)、`CACHE_TTL_MS`、`TAP_LOCK_MS`、`NEUTRAL_ANSWERS`、`CANDIDATE_POOL_SIZE`。

## 5. 画面(`index.html`、`#app` 内)

表示の優先順は上から。`showTypeList` が true なら一覧のみ、それ以外は下の `<template v-else>` 内。

| 画面 | 条件 | 主な要素 |
| --- | --- | --- |
| 全カプ一覧 | `showTypeList` | `.type-grid` のカード(画像+カプ名)。タップで詳細モーダル(`listDetail`)。結果のカプには「あなたの結果」バッジ。ボタン文言は `quizFinished` で「結果に戻る/トップに戻る」 |
| イントロ | `!quizStarted && !isLoading` | 説明、診断スタート、全カプ一覧(データ読込が終わるまでイントロ全体を出さず、ボタンが遅れて現れるのを防ぐ) |
| ローディング/エラー | `isLoading`(起動直後から表示) | スピナー or 再読み込み |
| 質問 | `!isLoading && !quizFinished && quizStarted` | 質問文、選択肢ボタン(`answerClass` で色分け)、一つ前に戻る、トップに戻る |
| 結果 | `quizFinished` | カプ名(背景色=`capColor`)、画像(`resultImageError` でなければ)、おすすめポイント/コンテンツ、`<details>` あなたの回答、ポスト、全カプ一覧、もう一度 |

- 画面切替は `playSlide('left'|'right')` が `#app` にクラス付与(進む=right、戻る=left)。
- ポスト: `shareOnTwitter` が `twitter.com/intent/tweet` を開く。文面は `【リョ受けカプ診断】あなたへのおすすめリョ受けカプは:『{result}』 #リョ受けカプ診断` + 現在のURL。
- 一覧の詳細モーダル表示中は `body.modal-open`(`watch: listDetailCode`)で背面スクロール禁止。

## 6. カプ名の背景色(`capColor`)

優先順: 画像のふち色(`edgeColors[code]`)→ キャプションの `bgColor` → `#888888`。
`imageEdgeColor(img)`: 画像を幅300pxのcanvasに描き、各行・各列の最外周の不透明ピクセルの2px内側をサンプルし、色(16段階に量子化)の最頻値を返す。`<img @load="readEdgeColor">` で呼ぶ。canvas読取に失敗しても例外は握りつぶして予備色で表示。画像が無ければ `missingImages[code]` で「No Image」。

## 7. デザイン規約(`styles.css`)

- 背景 `--bg:#4a6ed9`、白いカード `.content-box`(幅 `min(92vw,520px)`、角丸24px)、中央揃え。フォントは M PLUS Rounded 1c。
- 回答色: はい=緑 `--yes`、いいえ=赤 `--no`、どちらとも=グレー `--neutral`、他=`answer-other`。
- ホバーは `@media (hover: hover)` 内だけ(スマホで張り付かないように)。
- スマホ前提: `touch-action: manipulation`、`overflow-x: hidden`(アニメ中の横はみ出し対策)。変更時はスマホ幅で確認すること。

## 8. 変更時のチェックリスト

- `app.js` / CSS を変えたら `index.html` の `?v=日付`(3箇所: styles/animation/app)を更新。
- データ形式を変えたら `CACHE_VERSION` を上げる。
- シートの構成を変えたら `question.json` / `captions.json` / `code.json` も揃える(フォールバック)。
- 新カプ追加: キャプションシートに行 → 質問シートに列と各回答の `1` → `img/コード.png` → (任意)`code.json`。
- ローカル確認: `python3 -m http.server 8000`(file:// では fetch が動かない)。
- テストは無い。診断の流れ(開始→回答→戻る→結果→一覧→やり直し)を手動で確認する。
- 公開は `main` 反映で GitHub Pages が更新。あわせて `.github/workflows/deploy.yml` がリトルサーバーへFTPデプロイ(Secrets: `FTP_SERVER` `FTP_USERNAME` `FTP_PASSWORD` `FTP_SERVER_DIR`。docs・README・CLAUDE.md・.github は送らない)。ブランチ運用は `claude/...` ブランチ→PR。
- サイト全体を検索エンジンに載せない方針(`noindex` meta + `robots.txt`)。解除する場合は両方を外す。

## 8.5 セキュリティ・保全の方針

- `index.html` / `admin.html` に CSP の meta(`'unsafe-eval'` は Vue のブラウザ内テンプレートコンパイルに必要)。外部スクリプトを足す場合は CSP も更新する。
- 画像アップロードはGASの合言葉認証の後でのみ動き、コード・PNG形式・サイズを検証する。GitHubトークンは最小権限で、GAS外に出さない。
- 管理画面の合言葉はGAS側(`ADMIN_PASSWORD`)で照合。失敗10回で15分ロック、定数時間比較。localStorage への記憶は既定OFF。
- GAS の保存: 見出し検証・サイズ上限、2シート分のバックアップ(10世代・非表示)を先に取ってから上書き、読み込み時の指紋(`baseFingerprint`)と一致しなければ拒否、書式を `@` にして数式化を防ぐ。`action:"load"` で最新シートを返す(公開CSVは遅れるため)。
- GAS を変えたら README の手順で再デプロイ。古いGASでも管理画面は動く(読み込みは公開CSV、競合検知なし)。
- デプロイは FTPS(`protocol: ftps`)。

## 9. 既知の制約・注意

- 二次創作(非公式)の注意書き・ご注意文言は、イントロ・README・フッターにある。削除しない。
- シート編集の反映は最大5分遅延(キャッシュ)。
- 質問が少ない/偏ると候補が複数残るまま終了し、ランダムで1つを出す(仕様)。
- 画像のふち色は透過PNG+縁取り前提。縁取りの無い画像では色がずれることがある。
