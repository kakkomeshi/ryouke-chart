// 管理画面（admin.html）の「シートに保存」を受け取る Google Apps Script
// 設置手順は README の「管理画面からシートに直接保存する」を参照
//
// 合言葉は、スクリプトのコードではなく「スクリプト プロパティ」の ADMIN_PASSWORD に入れる

// 書き込み先のシートを gid（シートのURL末尾の gid=...）で指定する
const CAPTION_GID = 1415169452;
const QUESTION_GID = 2056857271;

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const password = PropertiesService.getScriptProperties().getProperty("ADMIN_PASSWORD");
    if (!password || body.password !== password) {
      return reply({ ok: false, error: "合言葉が違います" });
    }
    // ログイン確認だけ（管理画面の入口で使う）
    if (body.action === "check") return reply({ ok: true });
    validate(body.captions);
    validate(body.questions);

    // 同時に保存されて中身が混ざらないようにする
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      const book = SpreadsheetApp.getActiveSpreadsheet();
      writeSheet(book, CAPTION_GID, body.captions);
      writeSheet(book, QUESTION_GID, body.questions);
    } finally {
      lock.releaseLock();
    }
    return reply({ ok: true });
  } catch (error) {
    return reply({ ok: false, error: String(error) });
  }
}

// ブラウザで開いたときの動作確認用
function doGet() {
  return reply({ ok: true, message: "管理画面の保存用スクリプトは動いています" });
}

function validate(rows) {
  if (!Array.isArray(rows) || rows.length < 2 || !Array.isArray(rows[0])) {
    throw new Error("送られたデータの形式が正しくありません");
  }
}

function findSheet(book, gid) {
  const sheet = book.getSheets().find(s => s.getSheetId() === gid);
  if (!sheet) throw new Error("gid=" + gid + " のシートが見つかりません");
  return sheet;
}

// 書き込む前に、今の内容を「バックアップ_シート名」シートに1世代だけ控える
function writeSheet(book, gid, rows) {
  const sheet = findSheet(book, gid);
  const old = sheet.getDataRange().getValues();
  const backupName = "バックアップ_" + sheet.getName();
  const backup = book.getSheetByName(backupName) || book.insertSheet(backupName);
  backup.clear();
  backup.getRange(1, 1, old.length, old[0].length).setValues(old);

  const width = Math.max.apply(null, rows.map(r => r.length));
  const values = rows.map(r => r.concat(Array(width - r.length).fill("")));
  sheet.clearContents();
  sheet.getRange(1, 1, values.length, width).setValues(values);
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
