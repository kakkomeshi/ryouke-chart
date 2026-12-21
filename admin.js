// 管理画面：キャプション・おすすめコンテンツ・質問を編集して、スプレッドシート用に書き出す
// ※ シートのURLとCSVの形式は app.js と同じものを使う（app.js を変えたらここも合わせる）
const QUESTION_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vRGkIj_-kHbTmRYcnDk3fjZdM0qpC7jNzXHKw4NRujWf_4DSM5LKXa6VyQ3-ZQK52IgM29zi3A-cN-7/pub?gid=2056857271&single=true&output=csv";
const CAPTION_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vRGkIj_-kHbTmRYcnDk3fjZdM0qpC7jNzXHKw4NRujWf_4DSM5LKXa6VyQ3-ZQK52IgM29zi3A-cN-7/pub?gid=1415169452&single=true&output=csv";
const SAVE_SETTINGS_KEY = "ryoukeChartAdminSave_v1";
const DRAFT_KEY = "ryoukeChartAdminDraft_v1";
const STANDARD_ANSWERS = ["はい", "いいえ", "どちらともいえない"];
const INVERT_KEY = "ryoukeChartAdminAutoInvert_v1";
const OFF_VALUES = ["off", "0", "false", "無効", "オフ"]; // app.js と同じ
// 回答ボタンの標準の色（styles.css の --yes / --no / --neutral と、その他=--primary）
const DEFAULT_BUTTON_COLORS = { "はい": "#2fa86b", "いいえ": "#e5534b", "どちらともいえない": "#8e97ab" };
const DEFAULT_OTHER_BUTTON_COLOR = "#4a6ed9";
const COLOR_PATTERN = /^#[0-9a-f]{3,8}$/i;

const FETCH_TIMEOUT_MS = 10000;

async function fetchJson(url) {
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    return response.json();
}

async function fetchText(url) {
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    return response.text();
}

// CSV → 2次元配列（ダブルクォート・改行入りのセルにも対応）
function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let inQuotes = false;
    text = text.replace(/^\uFEFF/, "");
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (inQuotes) {
            if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
            else if (char === '"') inQuotes = false;
            else cell += char;
        } else if (char === '"') inQuotes = true;
        else if (char === ",") { row.push(cell); cell = ""; }
        else if (char === "\n" || char === "\r") {
            if (char === "\r" && text[i + 1] === "\n") i++;
            row.push(cell); rows.push(row); row = []; cell = "";
        } else cell += char;
    }
    if (cell !== "" || row.length > 0) { row.push(cell); rows.push(row); }
    return rows;
}

// キャプションシート → { types, captions }（types の並びはシート順）
function parseCaptionCsv(text) { return parseCaptionRows(parseCsv(text)); }
function parseCaptionRows(allRows) {
    const [header, ...rows] = allRows;
    const idx = name => header.findIndex(h => h.trim().toLowerCase() === name.toLowerCase());
    const col = { name: idx("カップリング名"), code: idx("code"), caption: idx("caption"),
        story: idx("recommendscene"), bgColor: idx("bgColor"), data: idx("data") };
    const get = (cells, i) => (i >= 0 ? (cells[i] || "").trim() : "");
    const types = {};
    const captions = {};
    rows.forEach(cells => {
        const code = get(cells, col.code);
        if (!code) return;
        types[code] = get(cells, col.name);
        captions[code] = { caption: get(cells, col.caption), recommendStory: get(cells, col.story),
            bgColor: get(cells, col.bgColor), data: get(cells, col.data) };
    });
    if (!Object.keys(types).length) throw new Error("キャプションシートを読み取れませんでした");
    return { types, captions };
}

// 質問シート → questions 配列
function parseQuestionCsv(text, types) { return parseQuestionRows(parseCsv(text), types); }
// 見出しに「有効」（質問の1行目に ON/OFF）と「ボタン色」（回答ごと）の列があれば読む。無くてもよい
function parseQuestionRows(allRows, types) {
    const [header, ...rows] = allRows;
    const codeByName = Object.fromEntries(Object.entries(types).map(([c, n]) => [n, c]));
    const enabledColumn = header.findIndex((n, i) => i >= 2 && n.trim() === "有効");
    const colorColumn = header.findIndex((n, i) => i >= 2 && n.trim() === "ボタン色");
    const typeColumns = [];
    header.forEach((n, index) => {
        if (index < 2 || index === enabledColumn || index === colorColumn) return;
        const code = codeByName[n.trim()] || (types[n.trim()] ? n.trim() : null);
        if (code) typeColumns.push({ code, index });
    });
    const questions = [];
    rows.forEach(cells => {
        const q = (cells[0] || "").trim();
        const answer = (cells[1] || "").trim();
        if (q) {
            const enabledCell = enabledColumn >= 0 ? (cells[enabledColumn] || "").trim().toLowerCase() : "";
            questions.push({ question: q, enabled: !OFF_VALUES.includes(enabledCell), options: [] });
        }
        if (!answer || !questions.length) return;
        const colorCell = colorColumn >= 0 ? (cells[colorColumn] || "").trim() : "";
        questions[questions.length - 1].options.push({
            answer,
            includedTypes: typeColumns.filter(({ index }) => (cells[index] || "").trim() === "1").map(({ code }) => code),
            color: COLOR_PATTERN.test(colorCell) ? colorCell : "",
        });
    });
    return questions.filter(q => q.options.length);
}

// スプレッドシートに貼り付けられる形式（タブ区切り。改行・引用符を含むセルは "" で囲む）
function toTsv(rows) {
    const esc = v => (/[\t\n\r"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    return rows.map(r => r.map(esc).join("\t")).join("\n");
}


// ---- 出現確率のシミュレーション（app.js の出題ロジックと同じ動きを再現する） ----
// app.js の NEUTRAL_ANSWERS / CANDIDATE_POOL_SIZE と同じ値にしておく
const NEUTRAL_ANSWERS = ["どちらともいえない"];
const CANDIDATE_POOL_SIZE = 2;

function popcount32(x) {
    x -= (x >>> 1) & 0x55555555;
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// 診断を何回かシミュレートして、カプごとの結果になる割合を返す
// mode: "all" = 全回答を同じ確率で選ぶ / "yesno" = 「どちらともいえない」を選ばない
function createSimulator(codes, questions, mode) {
    const n = codes.length;
    const W = Math.max(1, Math.ceil(n / 32));
    const bit = Object.fromEntries(codes.map((c, i) => [c, i]));
    const qs = questions.map(q => ({
        options: q.options.map(o => {
            const mask = new Uint32Array(W);
            o.includedTypes.forEach(c => { if (c in bit) mask[bit[c] >>> 5] |= 1 << (bit[c] & 31); });
            return { neutral: NEUTRAL_ANSWERS.includes(o.answer), mask };
        }),
    }));
    const count = (rem, mask) => { let k = 0; for (let w = 0; w < W; w++) k += popcount32((rem[w] & mask[w]) >>> 0); return k; };
    const total = rem => { let k = 0; for (let w = 0; w < W; w++) k += popcount32(rem[w] >>> 0); return k; };

    const startMask = new Uint32Array(W);
    qs.forEach(q => q.options.forEach(o => { for (let w = 0; w < W; w++) startMask[w] |= o.mask[w]; }));
    const tally = new Float64Array(n);
    let none = 0, done = 0;

    function runOnce() {
        const rem = Uint32Array.from(startMask);
        const asked = new Uint8Array(qs.length);
        let qi = Math.floor(Math.random() * qs.length);
        for (let guard = 0; guard <= qs.length; guard++) {
            asked[qi] = 1;
            let options = qs[qi].options;
            if (mode === "yesno") {
                const non = options.filter(o => !o.neutral);
                if (non.length) options = non;
            }
            const chosen = options[Math.floor(Math.random() * options.length)];
            if (!chosen.neutral) for (let w = 0; w < W; w++) rem[w] &= chosen.mask[w];
            const remCount = total(rem);
            if (remCount <= 1) break;

            const valid = [];
            qs.forEach((q, i) => {
                if (asked[i]) return;
                const counts = q.options.map(o => count(rem, o.mask));
                if (!counts.every(k => k > 0) || !counts.some(k => k < remCount)) return;
                const nn = q.options.map((o, k) => (o.neutral ? null : counts[k])).filter(k => k !== null);
                const sum = nn.reduce((s, k) => s + k, 0);
                const score = sum === 0 ? remCount : nn.reduce((s, k) => s + k * k, 0) / sum;
                valid.push({ i, score, tie: Math.random() });
            });
            if (!valid.length) break;
            valid.sort((a, b) => a.score - b.score || a.tie - b.tie);
            const pool = valid.slice(0, CANDIDATE_POOL_SIZE);
            qi = pool[Math.floor(Math.random() * pool.length)].i;
        }
        const remCount = total(rem);
        if (remCount === 0) { none++; return; }
        let pick = Math.floor(Math.random() * remCount);
        for (let i = 0; i < n; i++) {
            if (rem[i >>> 5] & (1 << (i & 31))) { if (pick-- === 0) { tally[i]++; break; } }
        }
    }
    return {
        step(runs) { for (let k = 0; k < runs; k++) { runOnce(); done++; } },
        get done() { return done; },
        result() {
            const probs = {};
            codes.forEach((c, i) => { probs[c] = done ? tally[i] / done : 0; });
            return { probs, none: done ? none / done : 0 };
        },
    };
}

const emptyCaption = () => ({ caption: "", recommendStory: "", bgColor: "", data: "" });

Vue.createApp({
    data() {
        return {
            tab: "captions",
            loading: true,
            status: null,
            dirty: false,
            types: {},      // code -> カプ名（順序を保つ）
            captions: {},   // code -> { caption, recommendStory, bgColor, data }
            questions: [],
            selectedCode: null,
            uploading: false,
            selectedQ: 0,
            search: "",
            qsearch: "",
            imgMissing: {},
            saveUrl: (typeof ADMIN_SAVE_URL === "string" ? ADMIN_SAVE_URL : "").trim(),
            configuredUrl: typeof ADMIN_SAVE_URL === "string" && ADMIN_SAVE_URL.trim() !== "",
            savePassword: "",
            authed: false,
            checkingLogin: true,
            loggingIn: false,
            loginError: "",
            rememberLogin: false, // 既定はOFF（合言葉をこのブラウザに保存しない）
            baseFingerprint: "", // 読み込み時点のシートの指紋（保存時の競合検知）
            probs: null,
            probNone: 0,
            probMode: "all",
            probStatus: "",
            probToken: 0,
            probTimer: null,
            sortByProb: false,
            onlyUnset: false,
            autoInvert: false, // 「はい」を切り替えたら「いいえ」を自動で反転する
            saving: false,
        };
    },
    computed: {
        typeCodes() { return Object.keys(this.types); },
        typeList() { return this.typeCodes.map(code => ({ code, name: this.types[code] })); },
        filteredTypes() {
            const s = this.search.trim().toLowerCase();
            const list = this.typeList.filter(t => !s || t.name.toLowerCase().includes(s) || t.code.toLowerCase().includes(s));
            if (this.sortByProb && this.probs) list.sort((a, b) => (this.probs[b.code] || 0) - (this.probs[a.code] || 0));
            return list;
        },
        answerRows() {
            const code = this.selectedCode;
            return this.questions.map((q, index) => ({ q, index }))
                .filter(item => !this.onlyUnset || !item.q.options.some(o => o.includedTypes.includes(code)));
        },
        enabledCount() { return this.questions.filter(q => q.enabled !== false).length; },
        onCount() { return this.questions.reduce((s, q) => s + q.options.filter(o => o.includedTypes.includes(this.selectedCode)).length, 0); },
        totalOptions() { return this.questions.reduce((s, q) => s + q.options.length, 0); },
        filteredQuestions() {
            const s = this.qsearch.trim();
            return this.questions.map((q, index) => ({ q, index })).filter(item => !s || item.q.question.includes(s));
        },
        current() { return this.selectedCode ? this.captions[this.selectedCode] : null; },
        currentQ() { return this.questions[this.selectedQ] || null; },
        allWarnings() {
            const list = [];
            if (this.questions.length && !this.questions.some(q => q.enabled !== false)) list.push("有効な質問が1つもありません（サイトは予備データを表示します）");
            this.questions.forEach((q, i) => this.questionWarnings(q).forEach(w => list.push(`質問${i + 1}「${q.question.slice(0, 20)}」: ${w}`)));
            const seen = {};
            this.typeCodes.forEach(code => {
                const name = this.types[code].trim();
                if (!name) list.push(`${code} のカプ名が空です`);
                else if (seen[name]) list.push(`カプ名「${name}」が ${seen[name]} と ${code} で重複しています（質問シートの列が正しく対応しなくなります）`);
                else seen[name] = code;
            });
            return list;
        },
        captionRows() {
            const rows = [["カップリング名", "code", "caption", "recommendscene", "bgColor", "data"]];
            this.typeCodes.forEach(code => {
                const c = this.captions[code] || emptyCaption();
                rows.push([this.types[code], code, c.caption, c.recommendStory, c.bgColor, c.data]);
            });
            return rows;
        },
        captionTsv() { return toTsv(this.captionRows); },
        questionRows() {
            const rows = [["質問テキスト", "回答", "有効", "ボタン色", ...this.typeCodes.map(c => this.types[c])]];
            this.questions.forEach(q => q.options.forEach((opt, i) => {
                rows.push([i === 0 ? q.question : "", opt.answer, i === 0 ? (q.enabled === false ? "OFF" : "ON") : "", opt.color || "",
                    ...this.typeCodes.map(c => (opt.includedTypes.includes(c) ? "1" : ""))]);
            }));
            return rows;
        },
        questionTsv() { return toTsv(this.questionRows); },
        captionsJson() {
            const out = {};
            this.typeCodes.forEach(code => { const c = this.captions[code] || emptyCaption();
                out[code] = { caption: c.caption, recommendStory: c.recommendStory, data: c.data, bgColor: c.bgColor }; });
            return JSON.stringify({ captions: out }, null, 4) + "\n";
        },
        questionsJson() { return JSON.stringify({ questions: this.questions }, null, 4) + "\n"; },
        codeJson() { return JSON.stringify({ types: this.types }, null, 4) + "\n"; },
    },
    watch: {
        selectedCode() { /* 切り替え時は何もしない */ },
    },
    async mounted() {
        window.addEventListener("beforeunload", e => { if (this.dirty) { e.preventDefault(); e.returnValue = ""; } });
        // 記憶してあるログイン情報があれば、自動でログインを試す
        try { this.autoInvert = localStorage.getItem(INVERT_KEY) === "1"; } catch (e) { /* noop */ }
        try {
            const s = JSON.parse(localStorage.getItem(SAVE_SETTINGS_KEY) || "{}");
            if (!this.configuredUrl) this.saveUrl = s.url || "";
            this.savePassword = s.password || "";
        } catch (e) { /* noop */ }
        if (this.saveUrl && this.savePassword) {
            try { await this.verifyPassword(); this.authed = true; } catch (e) { this.savePassword = ""; }
        }
        this.checkingLogin = false;
        if (this.authed) await this.startEditor();
    },
    methods: {
        // 合言葉の確認（Apps Script 側で照合する。URLにはGETで届かないよう POST）
        async postToScript(payload) {
            const response = await fetch(this.saveUrl.trim(), { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
                body: JSON.stringify({ password: this.savePassword, ...payload }), signal: AbortSignal.timeout(30000) });
            return response.json();
        },
        async verifyPassword() {
            const result = await this.postToScript({ action: "check" });
            if (!result.ok) throw new Error(result.error || "ログインできませんでした");
        },
        async login() {
            this.loggingIn = true;
            this.loginError = "";
            try {
                await this.verifyPassword();
                this.saveSettings();
                this.authed = true;
                await this.startEditor();
            } catch (error) {
                this.loginError = "ログインできませんでした: " + error.message + "（URL・合言葉・スクリプトの設置を確認してください）";
            }
            this.loggingIn = false;
        },
        logout() {
            if (this.dirty && !confirm("未書き出しの変更は、このブラウザの下書きに残ります。ログアウトしますか？")) return;
            try { localStorage.removeItem(SAVE_SETTINGS_KEY); } catch (e) { /* noop */ }
            this.savePassword = "";
            this.authed = false;
        },
        // ---- 出現確率 ----
        pctText(code) {
            const p = this.probs && this.probs[code];
            return p === undefined ? "" : (p * 100).toFixed(1) + "%";
        },
        scheduleProb(delay) {
            clearTimeout(this.probTimer);
            this.probTimer = setTimeout(() => this.runProb(), delay);
        },
        // 画面が固まらないよう、少しずつ計算する
        async runProb() {
            // OFF の質問は出題されないので、シミュレーションからも外す
            const activeQuestions = this.questions.filter(q => q.enabled !== false);
            if (!activeQuestions.length || !this.typeCodes.length) { this.probs = null; this.probStatus = ""; return; }
            const token = ++this.probToken;
            const RUNS = 20000, CHUNK = 500;
            const sim = createSimulator(this.typeCodes, JSON.parse(JSON.stringify(activeQuestions)), this.probMode);
            while (sim.done < RUNS) {
                sim.step(CHUNK);
                this.probStatus = `計算中... ${Math.round(sim.done / RUNS * 100)}%`;
                await new Promise(r => setTimeout(r));
                if (token !== this.probToken) return; // 新しい計算が始まったので中止
            }
            const { probs, none } = sim.result();
            this.probs = probs;
            this.probNone = none;
            this.probStatus = `${RUNS.toLocaleString()}回の平均${none > 0 ? `／該当なし ${(none * 100).toFixed(1)}%` : ""}。全カプ均等なら ${(100 / this.typeCodes.length).toFixed(1)}%`;
        },
        async startEditor() {
            const draft = this.readDraft();
            if (draft) {
                this.applyData(draft);
                this.dirty = true;
                this.setStatus("ok", "前回の下書きを読み込みました。最新のシートに戻したい場合は「書き出し」タブから読み込み直せます。");
                this.loading = false;
            } else {
                await this.loadFromSource();
            }
        },
        setStatus(type, text) { this.status = { type, text }; },
        applyData({ types, captions, questions, baseFingerprint }) {
            this.baseFingerprint = baseFingerprint || "";
            this.types = types;
            this.captions = captions;
            // 古い下書きにも enabled / color を持たせる
            questions.forEach(q => { q.enabled = q.enabled !== false; q.options.forEach(o => { o.color = o.color || ""; }); });
            this.questions = questions;
            this.typeCodes.forEach(c => { if (!this.captions[c]) this.captions[c] = emptyCaption(); });
            this.selectedCode = this.typeCodes[0] || null;
            this.selectedQ = 0;
            this.imgMissing = {};
        },
        // スプレッドシート → だめならリポジトリ内のJSON
        async loadFromSource() {
            this.loading = true;
            this.status = null;
            try {
                let data;
                try {
                    // まず Apps Script から今のシートを直接読む（公開CSVは反映が遅れるため）。だめなら公開CSV
                    let live = null;
                    try {
                        const result = await this.postToScript({ action: "load" });
                        if (result.ok && result.captions && result.questions) live = result;
                    } catch (error) { console.warn("Apps Script からの読み込みに失敗しました。公開CSVを使います:", error); }
                    let parsed, questions, baseFingerprint = "";
                    if (live) {
                        parsed = parseCaptionRows(live.captions);
                        questions = parseQuestionRows(live.questions, parsed.types);
                        baseFingerprint = live.fingerprint;
                    } else {
                        parsed = parseCaptionCsv(await fetchText(CAPTION_CSV_URL));
                        questions = parseQuestionCsv(await fetchText(QUESTION_CSV_URL), parsed.types);
                    }
                    if (!questions.length) throw new Error("質問シートを読み取れませんでした");
                    data = { types: parsed.types, captions: parsed.captions, questions, baseFingerprint };
                } catch (error) {
                    console.warn("スプレッドシートを読み込めなかったので予備のJSONを使います:", error);
                    const [code, cap, q] = await Promise.all([fetchJson("code.json"), fetchJson("captions.json"), fetchJson("question.json")]);
                    data = { types: code.types, questions: q.questions, captions: {}, baseFingerprint: "" };
                    Object.keys(code.types).forEach(c => { data.captions[c] = { ...emptyCaption(), ...(cap.captions[c] || {}) }; });
                    this.setStatus("error", "スプレッドシートを読み込めなかったため、リポジトリ内の予備データを表示しています。最新でない可能性があります。");
                }
                this.applyData(data);
                this.dirty = false;
                this.clearDraft();
            } catch (error) {
                this.setStatus("error", "データを読み込めませんでした: " + error.message);
            }
            this.loading = false;
            this.scheduleProb(0);
        },
        async reloadFromSheet() {
            if (this.dirty && !confirm("下書きを破棄して、スプレッドシートの内容を読み込み直します。よろしいですか？")) return;
            await this.loadFromSource();
            this.tab = "captions";
        },
        // ---- 下書き ----
        touch() {
            this.dirty = true;
            this.scheduleProb(1200);
            try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ types: this.types, captions: this.captions, questions: this.questions, baseFingerprint: this.baseFingerprint })); } catch (e) { /* 保存できなくても続ける */ }
        },
        readDraft() {
            try { const raw = localStorage.getItem(DRAFT_KEY); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
        },
        clearDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* noop */ } },
        // ---- カプ ----
        colorOf(code) {
            const c = this.captions[code] && this.captions[code].bgColor;
            return /^#[0-9a-f]{3,8}$/i.test(c || "") ? c : "#888888";
        },
        colorValue(c) { return /^#[0-9a-f]{6}$/i.test(c || "") ? c : "#888888"; },
        addType() {
            const code = (prompt("新しいカプのコード（英大文字3文字など。他と重ならないもの）") || "").trim().toUpperCase();
            if (!code) return;
            if (!/^[A-Z0-9_-]{1,16}$/.test(code)) { alert("コードは英大文字・数字・「_」「-」の16文字以内にしてください"); return; }
            if (Object.prototype.hasOwnProperty.call(this.types, code)) { alert("そのコードはすでにあります"); return; }
            const name = (prompt("カプ名（例：○リョ）") || "").trim();
            if (!name) return;
            this.types[code] = name;
            this.captions[code] = emptyCaption();
            this.selectedCode = code;
            this.search = "";
            this.touch();
        },
        removeType() {
            const code = this.selectedCode;
            if (!confirm(`「${this.types[code]}」を削除します。質問の回答からも外れます。よろしいですか？`)) return;
            delete this.types[code];
            delete this.captions[code];
            this.questions.forEach(q => q.options.forEach(o => { o.includedTypes = o.includedTypes.filter(c => c !== code); }));
            this.selectedCode = this.typeCodes[0] || null;
            this.touch();
        },
        // ---- 質問 ----
        addQuestion() {
            this.questions.push({ question: "", enabled: true, options: STANDARD_ANSWERS.map(answer => ({ answer, color: "", includedTypes: answer === "どちらともいえない" ? [...this.typeCodes] : [] })) });
            this.selectedQ = this.questions.length - 1;
            this.qsearch = "";
            this.touch();
        },
        removeQuestion() {
            if (!confirm("この質問を削除します。よろしいですか？")) return;
            this.questions.splice(this.selectedQ, 1);
            this.selectedQ = Math.max(0, Math.min(this.selectedQ, this.questions.length - 1));
            this.touch();
        },
        moveQuestion(delta) {
            const i = this.selectedQ, j = i + delta;
            if (j < 0 || j >= this.questions.length) return;
            [this.questions[i], this.questions[j]] = [this.questions[j], this.questions[i]];
            this.selectedQ = j;
            this.touch();
        },
        addOption(answer) {
            this.currentQ.options.push({ answer, color: "", includedTypes: [] });
            this.touch();
        },
        addStandardOptions() {
            const have = this.currentQ.options.map(o => o.answer);
            STANDARD_ANSWERS.filter(a => !have.includes(a)).forEach(answer =>
                this.currentQ.options.push({ answer, color: "", includedTypes: answer === "どちらともいえない" ? [...this.typeCodes] : [] }));
            this.touch();
        },
        removeOption(i) { this.currentQ.options.splice(i, 1); this.touch(); },
        setAll(opt, on) { opt.includedTypes = on ? [...this.typeCodes] : []; this.touch(); },
        // 回答の ON/OFF を切り替える。q を渡し、自動反転がONなら「はい」⇔「いいえ」の相手側を逆の状態にする
        toggle(opt, code, q) {
            const i = opt.includedTypes.indexOf(code);
            if (i >= 0) opt.includedTypes.splice(i, 1); else opt.includedTypes.push(code);
            const pair = { "はい": "いいえ", "いいえ": "はい" }[opt.answer];
            if (this.autoInvert && q && pair) {
                const other = q.options.find(o => o.answer === pair);
                if (other) this.setIncluded(other, code, i < 0 ? false : true);
            }
            this.touch();
        },
        setIncluded(opt, code, on) {
            const i = opt.includedTypes.indexOf(code);
            if (on && i < 0) opt.includedTypes.push(code);
            if (!on && i >= 0) opt.includedTypes.splice(i, 1);
        },
        saveAutoInvert() { try { localStorage.setItem(INVERT_KEY, this.autoInvert ? "1" : "0"); } catch (e) { /* noop */ } },
        // 「いいえ」を「はい」の反転（はいで残らないカプ全部）にそろえる
        invertNoFromYes(q) {
            const yes = q.options.find(o => o.answer === "はい");
            const no = q.options.find(o => o.answer === "いいえ");
            if (!yes || !no) { alert("この質問には「はい」と「いいえ」の両方が必要です"); return; }
            no.includedTypes = this.typeCodes.filter(c => !yes.includedTypes.includes(c));
            this.touch();
        },
        toggleQuestion(q) { q.enabled = q.enabled === false; this.touch(); },
        defaultButtonColor(answer) { return DEFAULT_BUTTON_COLORS[answer] || DEFAULT_OTHER_BUTTON_COLOR; },
        optionColorValue(opt) { return /^#[0-9a-f]{6}$/i.test(opt.color || "") ? opt.color : this.defaultButtonColor(opt.answer); },
        setOptionColor(opt, value) { opt.color = value; this.touch(); },
        questionWarnings(q) {
            const w = [];
            if (!q.question.trim()) w.push("質問文が空です");
            if (q.options.length < 2) w.push("回答が2つ未満です");
            q.options.forEach(o => {
                if (!o.answer.trim()) w.push("回答名が空の選択肢があります");
                else if (!o.includedTypes.length) w.push(`「${o.answer}」に残るカプが1つもありません（選ぶと候補が0になります）`);
            });
            return w;
        },
        // ---- シートに直接保存（Google Apps Script 経由） ----
        saveSettings() {
            try {
                if (this.rememberLogin) localStorage.setItem(SAVE_SETTINGS_KEY, JSON.stringify({ url: this.saveUrl.trim(), password: this.savePassword }));
                else localStorage.removeItem(SAVE_SETTINGS_KEY);
            } catch (e) { /* noop */ }
        },
        async saveToSheet() {
            if (this.allWarnings.length && !confirm("確認事項の警告があります。このまま保存しますか？")) return;
            if (!this.baseFingerprint && !confirm("シートの最新状態を確認できていません（予備データ/古い保存スクリプト）。他の人の編集を上書きする可能性があります。それでも保存しますか？")) return;
            if (!confirm("キャプションシートと質問シートの全体を置き換えて保存します。よろしいですか？")) return;
            this.saving = true;
            try {
                const body = JSON.stringify({
                    password: this.savePassword,
                    captions: this.captionRows,
                    questions: this.questionRows,
                    baseFingerprint: this.baseFingerprint,
                });
                // Apps Script は text/plain で送ると事前確認（プリフライト）なしで受け取れる
                const response = await fetch(this.saveUrl.trim(), { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body, signal: AbortSignal.timeout(60000) });
                const result = await response.json();
                if (!result.ok) throw new Error(result.error || "保存に失敗しました");
                if (result.fingerprint) this.baseFingerprint = result.fingerprint;
                this.dirty = false;
                this.clearDraft();
                this.setStatus("ok", "シートに保存しました。サイトへの反映は、シートの公開CSVの更新のため数分かかることがあります。");
            } catch (error) {
                this.setStatus("error", "保存できませんでした: " + error.message + "（URL・合言葉・スクリプトの設置を確認してください）");
            }
            this.saving = false;
        },
        // ---- 画像アップロード（GAS経由でリポジトリの img/ に保存） ----
        async uploadImage(event) {
            const input = event.target, file = input.files && input.files[0];
            input.value = "";
            if (!file) return;
            const code = this.selectedCode;
            if (file.type !== "image/png") return this.setStatus("error", "PNG画像を選んでください");
            if (file.size > 1.5 * 1024 * 1024) return this.setStatus("error", "画像が大きすぎます（1.5MBまで）");
            if (!this.saveUrl.trim() || !this.savePassword) return this.setStatus("error", "「書き出し」タブで保存先URLと合言葉を入力してから、もう一度アップロードしてください");
            if (!confirm(`img/${code}.png を差し替えて公開します（元の画像はGitHubの履歴に残ります）。よろしいですか？`)) return;
            this.uploading = true;
            try {
                const dataUrl = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = () => reject(new Error("画像を読み込めませんでした"));
                    reader.readAsDataURL(file);
                });
                const response = await fetch(this.saveUrl.trim(), { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
                    body: JSON.stringify({ password: this.savePassword, action: "uploadImage", code, imageBase64: String(dataUrl).split(",")[1] || "" }), signal: AbortSignal.timeout(60000) });
                const result = await response.json();
                if (!result.ok) throw new Error(result.error || "アップロードに失敗しました");
                this.imgMissing[code] = false;
                this.setStatus("ok", `img/${code}.png を保存しました。サイトへの反映は数分かかります（反映まではプレビューが古いままのことがあります）。`);
            } catch (error) {
                this.setStatus("error", "アップロードできませんでした: " + error.message);
            }
            this.uploading = false;
        },
        // ---- 書き出し ----
        async copy(text, label) {
            try {
                await navigator.clipboard.writeText(text);
                this.setStatus("ok", `${label}をコピーしました。スプレッドシートのA1セルに貼り付けてください。`);
            } catch (e) {
                this.setStatus("error", "コピーできませんでした。下の枠の中身を全選択してコピーしてください。");
            }
        },
        download(name, content) {
            const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
            const a = document.createElement("a");
            a.href = url; a.download = name; a.click();
            URL.revokeObjectURL(url);
        },
    },
}).mount("#admin");
