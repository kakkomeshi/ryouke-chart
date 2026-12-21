// 管理画面：キャプション・おすすめコンテンツ・質問を編集して、スプレッドシート用に書き出す
// ※ シートのURLとCSVの形式は app.js と同じものを使う（app.js を変えたらここも合わせる）
const QUESTION_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vRGkIj_-kHbTmRYcnDk3fjZdM0qpC7jNzXHKw4NRujWf_4DSM5LKXa6VyQ3-ZQK52IgM29zi3A-cN-7/pub?gid=2056857271&single=true&output=csv";
const CAPTION_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vRGkIj_-kHbTmRYcnDk3fjZdM0qpC7jNzXHKw4NRujWf_4DSM5LKXa6VyQ3-ZQK52IgM29zi3A-cN-7/pub?gid=1415169452&single=true&output=csv";
const SAVE_SETTINGS_KEY = "ryoukeChartAdminSave_v1";
const DRAFT_KEY = "ryoukeChartAdminDraft_v1";
const STANDARD_ANSWERS = ["はい", "いいえ", "どちらともいえない"];

async function fetchJson(url) {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    return response.json();
}

async function fetchText(url) {
    const response = await fetch(url, { cache: "no-store" });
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
function parseCaptionCsv(text) {
    const [header, ...rows] = parseCsv(text);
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
function parseQuestionCsv(text, types) {
    const [header, ...rows] = parseCsv(text);
    const codeByName = Object.fromEntries(Object.entries(types).map(([c, n]) => [n, c]));
    const columnCodes = header.slice(2).map(n => codeByName[n.trim()] || (types[n.trim()] ? n.trim() : null));
    const questions = [];
    rows.forEach(cells => {
        const q = (cells[0] || "").trim();
        const answer = (cells[1] || "").trim();
        if (q) questions.push({ question: q, options: [] });
        if (!answer || !questions.length) return;
        questions[questions.length - 1].options.push({
            answer,
            includedTypes: columnCodes.filter((c, i) => c && (cells[i + 2] || "").trim() === "1"),
        });
    });
    return questions.filter(q => q.options.length);
}

// スプレッドシートに貼り付けられる形式（タブ区切り。改行・引用符を含むセルは "" で囲む）
function toTsv(rows) {
    const esc = v => (/[\t\n\r"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    return rows.map(r => r.map(esc).join("\t")).join("\n");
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
            rememberLogin: true,
            saving: false,
        };
    },
    computed: {
        typeCodes() { return Object.keys(this.types); },
        typeList() { return this.typeCodes.map(code => ({ code, name: this.types[code] })); },
        filteredTypes() {
            const s = this.search.trim().toLowerCase();
            return this.typeList.filter(t => !s || t.name.toLowerCase().includes(s) || t.code.toLowerCase().includes(s));
        },
        filteredQuestions() {
            const s = this.qsearch.trim();
            return this.questions.map((q, index) => ({ q, index })).filter(item => !s || item.q.question.includes(s));
        },
        current() { return this.selectedCode ? this.captions[this.selectedCode] : null; },
        currentQ() { return this.questions[this.selectedQ] || null; },
        allWarnings() {
            const list = [];
            this.questions.forEach((q, i) => this.questionWarnings(q).forEach(w => list.push(`質問${i + 1}「${q.question.slice(0, 20)}」: ${w}`)));
            this.typeCodes.forEach(code => {
                if (!this.types[code].trim()) list.push(`${code} のカプ名が空です`);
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
            const rows = [["質問テキスト", "回答", ...this.typeCodes.map(c => this.types[c])]];
            this.questions.forEach(q => q.options.forEach((opt, i) => {
                rows.push([i === 0 ? q.question : "", opt.answer,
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
        async verifyPassword() {
            const response = await fetch(this.saveUrl.trim(), { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
                body: JSON.stringify({ action: "check", password: this.savePassword }) });
            const result = await response.json();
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
        applyData({ types, captions, questions }) {
            this.types = types;
            this.captions = captions;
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
                    const { types, captions } = parseCaptionCsv(await fetchText(CAPTION_CSV_URL));
                    const questions = parseQuestionCsv(await fetchText(QUESTION_CSV_URL), types);
                    if (!questions.length) throw new Error("質問シートを読み取れませんでした");
                    data = { types, captions, questions };
                } catch (error) {
                    console.warn("スプレッドシートを読み込めなかったので予備のJSONを使います:", error);
                    const [code, cap, q] = await Promise.all([fetchJson("code.json"), fetchJson("captions.json"), fetchJson("question.json")]);
                    data = { types: code.types, questions: q.questions, captions: {} };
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
        },
        async reloadFromSheet() {
            if (this.dirty && !confirm("下書きを破棄して、スプレッドシートの内容を読み込み直します。よろしいですか？")) return;
            await this.loadFromSource();
            this.tab = "captions";
        },
        // ---- 下書き ----
        touch() {
            this.dirty = true;
            try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ types: this.types, captions: this.captions, questions: this.questions })); } catch (e) { /* 保存できなくても続ける */ }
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
            if (this.types[code]) { alert("そのコードはすでにあります"); return; }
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
            this.questions.push({ question: "", options: STANDARD_ANSWERS.map(answer => ({ answer, includedTypes: answer === "どちらともいえない" ? [...this.typeCodes] : [] })) });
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
            this.currentQ.options.push({ answer, includedTypes: [] });
            this.touch();
        },
        addStandardOptions() {
            const have = this.currentQ.options.map(o => o.answer);
            STANDARD_ANSWERS.filter(a => !have.includes(a)).forEach(answer =>
                this.currentQ.options.push({ answer, includedTypes: answer === "どちらともいえない" ? [...this.typeCodes] : [] }));
            this.touch();
        },
        removeOption(i) { this.currentQ.options.splice(i, 1); this.touch(); },
        setAll(opt, on) { opt.includedTypes = on ? [...this.typeCodes] : []; this.touch(); },
        toggle(opt, code) {
            const i = opt.includedTypes.indexOf(code);
            if (i >= 0) opt.includedTypes.splice(i, 1); else opt.includedTypes.push(code);
            this.touch();
        },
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
            if (!confirm("キャプションシートと質問シートの全体を置き換えて保存します。よろしいですか？")) return;
            this.saving = true;
            try {
                const body = JSON.stringify({
                    password: this.savePassword,
                    captions: this.captionRows,
                    questions: this.questionRows,
                });
                // Apps Script は text/plain で送ると事前確認（プリフライト）なしで受け取れる
                const response = await fetch(this.saveUrl.trim(), { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body });
                const result = await response.json();
                if (!result.ok) throw new Error(result.error || "保存に失敗しました");
                this.dirty = false;
                this.clearDraft();
                this.setStatus("ok", "シートに保存しました。サイトへの反映は、シートの公開CSVの更新のため数分かかることがあります。");
            } catch (error) {
                this.setStatus("error", "保存できませんでした: " + error.message + "（URL・合言葉・スクリプトの設置を確認してください）");
            }
            this.saving = false;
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
