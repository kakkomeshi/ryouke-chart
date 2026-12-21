// 管理画面（admin.html）の「シートに保存」を受け取る Google Apps Script
// 設置手順は README の「管理画面からシートに直接保存する」を参照
//
// 合言葉は、スクリプトのコードではなく「スクリプト プロパティ」の ADMIN_PASSWORD に入れる
// （16文字以上の推測されにくいもの。短いと総当たりされやすい）

// 書き込み先のシートを gid（シートのURL末尾の gid=...）で指定する
const CAPTION_GID = 1415169452;
const QUESTION_GID = 2056857271;

// 合言葉を間違えた回数の上限と、ロックする時間（秒）。全体で数える（誰が試しても共通）
const MAX_FAILURES = 10;
const LOCK_SECONDS = 15 * 60;
// バックアップを何世代残すか
const BACKUP_GENERATIONS = 10;
// 画像アップロード（管理画面 → img/コード.png をGitHubへコミット）
// トークンは「スクリプト プロパティ」の GITHUB_TOKEN に入れる（対象リポジトリの Contents: Read and write だけの fine-grained トークン）
const GITHUB_REPO = "kakkomeshi/ryouke-chart";
const GITHUB_BRANCH = "main";
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;
// 送られるデータの上限（セル数・1セルの文字数）
const MAX_CELLS = 20000;
const MAX_CELL_LENGTH = 5000;

function doPost(e) {
  try {
    if (isLockedOut()) {
      return reply({ ok: false, error: "試行回数が多すぎます。しばらくしてからやり直してください" });
    }
    const body = JSON.parse(e.postData.contents);
    const password = PropertiesService.getScriptProperties().getProperty("ADMIN_PASSWORD");
    if (!password || !safeEqual(String(body.password || ""), password)) {
      recordFailure();
      return reply({ ok: false, error: "合言葉が違います" });
    }
    clearFailures();
    // ログイン確認だけ（管理画面の入口で使う）
    if (body.action === "check") return reply({ ok: true });
    // 読み込み時点の内容の指紋を返す（保存時の競合検知に使う）
    if (body.action === "fingerprint") return reply({ ok: true, fingerprint: currentFingerprint() });

    // 今のシートの内容を返す（公開CSVは反映が遅れるため、管理画面はこちらから読む）
    if (body.action === "load") {
      const book = SpreadsheetApp.getActiveSpreadsheet();
      const read = gid => findSheet(book, gid).getDataRange().getValues().map(row => row.map(v => String(v)));
      return reply({ ok: true, captions: read(CAPTION_GID), questions: read(QUESTION_GID), fingerprint: currentFingerprint() });
    }

    // 画像を img/コード.png としてリポジトリに保存する
    if (body.action === "uploadImage") return reply(uploadImage(body.code, body.imageBase64));

    validate(body.captions, "キャプション");
    validate(body.questions, "質問");
    checkHeader(body.captions, ["カップリング名", "code"], "キャプション");
    checkHeader(body.questions, ["質問テキスト", "回答"], "質問");

    // 同時に保存されて中身が混ざらないようにする
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      // 管理画面を開いたあとに、シートが他で更新されていたら上書きしない
      if (body.baseFingerprint && body.baseFingerprint !== currentFingerprint()) {
        return reply({ ok: false, conflict: true, error: "読み込んだあとにシートが更新されています。「書き出し」タブからシートを読み込み直してください" });
      }
      const book = SpreadsheetApp.getActiveSpreadsheet();
      const captionValues = toValues(body.captions);
      const questionValues = toValues(body.questions);
      // 先に両方のバックアップを取ってから書き込む（途中で失敗しても元に戻せる）
      backupSheet(book, CAPTION_GID);
      backupSheet(book, QUESTION_GID);
      writeSheet(book, CAPTION_GID, captionValues);
      writeSheet(book, QUESTION_GID, questionValues);
      return reply({ ok: true, fingerprint: currentFingerprint() });
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    return reply({ ok: false, error: String(error) });
  }
}

// ブラウザで開いたときの動作確認用
function doGet() {
  return reply({ ok: true, message: "管理画面の保存用スクリプトは動いています" });
}

// ---- 合言葉の総当たり対策 ----
function isLockedOut() {
  const failures = Number(CacheService.getScriptCache().get("failures") || 0);
  return failures >= MAX_FAILURES;
}
function recordFailure() {
  const cache = CacheService.getScriptCache();
  const failures = Number(cache.get("failures") || 0) + 1;
  cache.put("failures", String(failures), LOCK_SECONDS);
  Utilities.sleep(1000); // 1回ごとに遅くする
}
function clearFailures() {
  CacheService.getScriptCache().remove("failures");
}
// 文字数や位置で処理時間が変わらない比較
function safeEqual(a, b) {
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

// ---- 入力の検証 ----
function validate(rows, label) {
  if (!Array.isArray(rows) || rows.length < 2 || !Array.isArray(rows[0])) {
    throw new Error(label + "のデータの形式が正しくありません");
  }
  let cells = 0;
  rows.forEach(row => {
    if (!Array.isArray(row)) throw new Error(label + "のデータの形式が正しくありません");
    cells += row.length;
    row.forEach(v => {
      if (typeof v !== "string" || v.length > MAX_CELL_LENGTH) {
        throw new Error(label + "に不正なセル（文字列以外、または長すぎる）があります");
      }
    });
  });
  if (cells > MAX_CELLS) throw new Error(label + "のデータが大きすぎます");
}
function checkHeader(rows, required, label) {
  required.forEach((name, i) => {
    if (String(rows[0][i] || "").trim() !== name) {
      throw new Error(label + "シートの見出し（" + (i + 1) + "列目は「" + name + "」）が正しくありません");
    }
  });
}

// ---- 読み書き ----
function findSheet(book, gid) {
  const sheet = book.getSheets().find(s => s.getSheetId() === gid);
  if (!sheet) throw new Error("gid=" + gid + " のシートが見つかりません");
  return sheet;
}

// 2つのシートの今の内容から作る指紋
function currentFingerprint() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const text = [CAPTION_GID, QUESTION_GID]
    .map(gid => JSON.stringify(findSheet(book, gid).getDataRange().getValues()))
    .join("\u0001");
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return Utilities.base64Encode(digest);
}

// 行の長さをそろえる
function toValues(rows) {
  const width = Math.max.apply(null, rows.map(r => r.length));
  return rows.map(r => r.concat(Array(width - r.length).fill("")));
}

// 書き込む前に、今の内容を「バックアップ_シート名_日時」シートに控える（BACKUP_GENERATIONS 世代）
function backupSheet(book, gid) {
  const sheet = findSheet(book, gid);
  const old = sheet.getDataRange().getValues();
  const stamp = Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyyMMdd-HHmmss");
  const prefix = "バックアップ_" + sheet.getName() + "_";
  const backup = book.insertSheet(prefix + stamp);
  backup.getRange(1, 1, old.length, old[0].length).setValues(old);
  backup.hideSheet();
  // 古い世代を消す
  const backups = book.getSheets().filter(s => s.getName().indexOf(prefix) === 0).map(s => s.getName()).sort();
  backups.slice(0, Math.max(0, backups.length - BACKUP_GENERATIONS)).forEach(name => book.deleteSheet(book.getSheetByName(name)));
}

// 全消去せず、新しい内容で上書きしてから余った範囲だけ消す（途中で失敗しても空にならない）
function writeSheet(book, gid, values) {
  const sheet = findSheet(book, gid);
  const lastRow = Math.max(sheet.getLastRow(), 1);
  const lastColumn = Math.max(sheet.getLastColumn(), 1);
  // 書式を「書式なしテキスト」にして、= で始まる文字が数式として実行されないようにする
  const target = sheet.getRange(1, 1, values.length, values[0].length);
  target.setNumberFormat("@");
  target.setValues(values);
  if (lastRow > values.length) sheet.getRange(values.length + 1, 1, lastRow - values.length, lastColumn).clearContent();
  if (lastColumn > values[0].length) sheet.getRange(1, values[0].length + 1, Math.max(lastRow, values.length), lastColumn - values[0].length).clearContent();
}

// ---- 画像アップロード ----
function uploadImage(code, base64) {
  if (!/^[A-Z]{3}$/.test(String(code || ""))) throw new Error("コードが正しくありません");
  if (typeof base64 !== "string" || !base64) throw new Error("画像データがありません");
  const bytes = Utilities.base64Decode(base64);
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error("画像が大きすぎます（1.5MBまで）");
  // PNGの先頭8バイトで種類を確認（拡張子の偽装対策）
  const magic = [137, 80, 78, 71, 13, 10, 26, 10];
  if (magic.some((b, i) => (bytes[i] & 255) !== b)) throw new Error("PNG画像ではありません");
  const token = PropertiesService.getScriptProperties().getProperty("GITHUB_TOKEN");
  if (!token) throw new Error("スクリプトプロパティ GITHUB_TOKEN が設定されていません");

  const url = "https://api.github.com/repos/" + GITHUB_REPO + "/contents/img/" + code + ".png";
  const headers = { Authorization: "Bearer " + token, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  // 既存ファイルがあれば上書きのため sha が必要
  let sha;
  const existing = UrlFetchApp.fetch(url + "?ref=" + GITHUB_BRANCH, { headers: headers, muteHttpExceptions: true });
  if (existing.getResponseCode() === 200) sha = JSON.parse(existing.getContentText()).sha;
  else if (existing.getResponseCode() !== 404) throw new Error("GitHubの確認に失敗しました（" + existing.getResponseCode() + "）");
  const payload = { message: "管理画面から画像を更新: " + code, content: base64, branch: GITHUB_BRANCH };
  if (sha) payload.sha = sha;
  const res = UrlFetchApp.fetch(url, { method: "put", contentType: "application/json", headers: headers, payload: JSON.stringify(payload), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200 && res.getResponseCode() !== 201) throw new Error("GitHubへの保存に失敗しました（" + res.getResponseCode() + "）");
  return { ok: true, replaced: !!sha };
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
