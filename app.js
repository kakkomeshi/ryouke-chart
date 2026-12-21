// スプレッドシート「ウェブに公開」のCSV URL
// シートの内容を変えると、ここから自動で読み込まれる
const QUESTION_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vRGkIj_-kHbTmRYcnDk3fjZdM0qpC7jNzXHKw4NRujWf_4DSM5LKXa6VyQ3-ZQK52IgM29zi3A-cN-7/pub?gid=2056857271&single=true&output=csv";
// キャプションシートのCSV URL
const CAPTION_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vRGkIj_-kHbTmRYcnDk3fjZdM0qpC7jNzXHKw4NRujWf_4DSM5LKXa6VyQ3-ZQK52IgM29zi3A-cN-7/pub?gid=1415169452&single=true&output=csv";

// sessionStorage のキー（データ形式を変えたら version を上げる）
const CACHE_VERSION = "v4";
// キャッシュの有効期間（ミリ秒）。シートを編集したら、この時間がたてば反映される
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_KEYS = ["questionData", "captionData", "typeData"];

// 回答・戻る操作のあと、次の操作を受け付けるまでの時間（ミリ秒）
// 連打で質問が飛ばされたり、意図しない回答になるのを防ぐ
const TAP_LOCK_MS = 400;

// 絞り込みをしない「どちらともいえない」系の回答
const NEUTRAL_ANSWERS = ["どちらともいえない"];

// 次の質問は「候補をなるべく均等に分けられる質問」の上位何問からランダムに選ぶか
// 1 にすると最も偏りが小さくなり、増やすほど流れのバリエーションが増える
const CANDIDATE_POOL_SIZE = 2;

// 通信のタイムアウト（ミリ秒）。シートが応答しないときにスピナーのまま止まらないように、時間が来たら失敗扱いにする
const FETCH_TIMEOUT_MS = 8000;

// シートやJSONに書かれた値を安全に使うための検証
const CODE_PATTERN = /^[A-Za-z0-9_-]{1,16}$/;
const COLOR_PATTERN = /^#[0-9a-f]{3,8}$/i;
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

// JSONを取得する（失敗したら例外）
async function fetchJson(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) {
        throw new Error(`Network response was not ok: ${response.status} ${response.statusText}`);
    }
    return response.json();
}

// テキストを取得する（失敗したら例外）
async function fetchText(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) {
        throw new Error(`Network response was not ok: ${response.status} ${response.statusText}`);
    }
    return response.text();
}

// CSVを2次元配列にする（ダブルクォート・改行入りのセルにも対応）
function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let inQuotes = false;
    text = text.replace(/^\uFEFF/, "");

    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (inQuotes) {
            if (char === '"' && text[i + 1] === '"') {
                cell += '"';
                i++;
            } else if (char === '"') {
                inQuotes = false;
            } else {
                cell += char;
            }
        } else if (char === '"') {
            inQuotes = true;
        } else if (char === ",") {
            row.push(cell);
            cell = "";
        } else if (char === "\n" || char === "\r") {
            if (char === "\r" && text[i + 1] === "\n") i++;
            row.push(cell);
            rows.push(row);
            row = [];
            cell = "";
        } else {
            cell += char;
        }
    }
    if (cell !== "" || row.length > 0) {
        row.push(cell);
        rows.push(row);
    }
    return rows;
}

// 質問シートのCSVを questions 配列に変換する
// 1行目: 質問テキスト, 回答, [有効], [ボタン色], カプ名...
// 質問テキストがある行から新しい質問、空の行は直前の質問の選択肢。1 のカプがその回答に含まれる
// 「有効」列(質問の1行目に書く。OFF/0/FALSE/無効 でその質問を出さない。空欄=ON)と「ボタン色」列(回答ごと。#rrggbb)は任意
const OFF_VALUES = ["off", "0", "false", "無効", "オフ"];
function parseQuestionCsv(text, types) {
    const [header, ...rows] = parseCsv(text);
    const codeByName = Object.assign(Object.create(null), Object.fromEntries(Object.entries(types).map(([code, name]) => [name, code])));

    const enabledColumn = header.findIndex((name, i) => i >= 2 && name.trim() === "有効");
    const colorColumn = header.findIndex((name, i) => i >= 2 && name.trim() === "ボタン色");
    const typeColumns = []; // { code, index }
    header.forEach((name, index) => {
        if (index < 2 || index === enabledColumn || index === colorColumn) return;
        const trimmed = name.trim();
        const code = codeByName[trimmed] || (hasOwn(types, trimmed) ? trimmed : null);
        if (trimmed && !code) {
            console.warn(`質問シートの列「${trimmed}」が code.json にありません`);
        }
        if (code) typeColumns.push({ code, index });
    });

    const questions = [];
    rows.forEach(cells => {
        const questionText = (cells[0] || "").trim();
        const answer = (cells[1] || "").trim();

        if (questionText) {
            const enabledCell = enabledColumn >= 0 ? (cells[enabledColumn] || "").trim().toLowerCase() : "";
            questions.push({ question: questionText, enabled: !OFF_VALUES.includes(enabledCell), options: [] });
        }
        if (!answer || questions.length === 0) return;

        const includedTypes = typeColumns.filter(({ index }) => (cells[index] || "").trim() === "1").map(({ code }) => code);
        const colorCell = colorColumn >= 0 ? (cells[colorColumn] || "").trim() : "";
        questions[questions.length - 1].options.push({ answer, includedTypes, color: COLOR_PATTERN.test(colorCell) ? colorCell : "" });
    });

    const valid = questions.filter(question => question.options.length > 0);
    if (valid.length === 0) {
        throw new Error("質問シートから質問を読み取れませんでした");
    }
    return valid;
}

// キャプションシートのCSVを captions オブジェクトに変換する
// 1行目: カップリング名, code, caption, recommendscene, bgColor, data
function parseCaptionCsv(text, types) {
    const [header, ...rows] = parseCsv(text);
    const codeByName = Object.assign(Object.create(null), Object.fromEntries(Object.entries(types).map(([code, name]) => [name, code])));
    const columnIndex = name => header.findIndex(h => h.trim().toLowerCase() === name.toLowerCase());
    const col = {
        name: columnIndex("カップリング名"),
        code: columnIndex("code"),
        caption: columnIndex("caption"),
        recommendStory: columnIndex("recommendscene"),
        bgColor: columnIndex("bgColor"),
        data: columnIndex("data"),
    };
    const cell = (cells, index) => (index >= 0 ? (cells[index] || "").trim() : "");

    const captions = {};
    rows.forEach(cells => {
        const codeCell = cell(cells, col.code);
        const code = hasOwn(types, codeCell) ? codeCell : codeByName[cell(cells, col.name)];
        if (!code) return;
        captions[code] = {
            caption: cell(cells, col.caption),
            recommendStory: cell(cells, col.recommendStory),
            data: cell(cells, col.data),
            bgColor: COLOR_PATTERN.test(cell(cells, col.bgColor)) ? cell(cells, col.bgColor) : "",
        };
    });

    if (Object.keys(captions).length === 0) {
        throw new Error("キャプションシートからデータを読み取れませんでした");
    }
    return captions;
}

// キャプションシートの「code」「カップリング名」列からカプ一覧を作る
function parseTypesFromCaptionCsv(text) {
    const [header, ...rows] = parseCsv(text);
    const codeIndex = header.findIndex(h => h.trim().toLowerCase() === "code");
    const nameIndex = header.findIndex(h => h.trim() === "カップリング名");
    if (codeIndex < 0 || nameIndex < 0) return {};

    const types = {};
    rows.forEach(cells => {
        const code = (cells[codeIndex] || "").trim();
        const name = (cells[nameIndex] || "").trim();
        if (CODE_PATTERN.test(code) && name) types[code] = name;
    });
    return types;
}

// まず loader を試し、失敗したらリポジトリ内のJSONを使う
async function loadWithFallback(loader, localUrl, key) {
    try {
        return await loader();
    } catch (error) {
        console.warn(`スプレッドシートの読み込みに失敗したためローカルデータを使用します (${key}):`, error);
        const data = await fetchJson(localUrl);
        return data[key];
    }
}

// sessionStorage を安全に読み書きする
function readCache(key) {
    try {
        const raw = sessionStorage.getItem(`${key}_${CACHE_VERSION}`);
        if (!raw) return null;
        const { savedAt, value } = JSON.parse(raw);
        if (!savedAt || Date.now() - savedAt > CACHE_TTL_MS) return null;
        return value;
    } catch (error) {
        return null;
    }
}

function writeCache(key, value) {
    try {
        sessionStorage.setItem(`${key}_${CACHE_VERSION}`, JSON.stringify({ savedAt: Date.now(), value }));
    } catch (error) {
        // キャッシュできなくても動作は続ける
    }
}

// カプ画像のふち（外周の縁取り）の色を読み取る
// 画像を小さく描き、各行・各列の「いちばん外側の不透明ピクセル」の少し内側の色を集めて、いちばん多い色を返す
function imageEdgeColor(img) {
    const width = 300;
    const height = Math.max(1, Math.round(img.naturalHeight * width / img.naturalWidth));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(img, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    const alphaAt = (x, y) => pixels[(y * width + x) * 4 + 3];

    const buckets = new Map(); // 似た色ごとに数と合計を集める
    const sample = (x, y) => {
        const i = (y * width + x) * 4;
        if (pixels[i + 3] < 250) return;
        const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
        const key = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4);
        const bucket = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 };
        bucket.count++;
        bucket.r += r;
        bucket.g += g;
        bucket.b += b;
        buckets.set(key, bucket);
    };
    const inset = 2; // ふちの境目はぼけているので少し内側を見る
    for (let y = 0; y < height; y++) {
        let left = -1, right = -1;
        for (let x = 0; x < width; x++) {
            if (alphaAt(x, y) >= 128) {
                if (left < 0) left = x;
                right = x;
            }
        }
        if (left < 0) continue;
        sample(Math.min(left + inset, width - 1), y);
        sample(Math.max(right - inset, 0), y);
    }
    for (let x = 0; x < width; x++) {
        let top = -1, bottom = -1;
        for (let y = 0; y < height; y++) {
            if (alphaAt(x, y) >= 128) {
                if (top < 0) top = y;
                bottom = y;
            }
        }
        if (top < 0) continue;
        sample(x, Math.min(top + inset, height - 1));
        sample(x, Math.max(bottom - inset, 0));
    }

    let best = null;
    buckets.forEach(bucket => {
        if (!best || bucket.count > best.count) best = bucket;
    });
    if (!best) return null;
    const hex = value => Math.round(value / best.count).toString(16).padStart(2, "0");
    return `#${hex(best.r)}${hex(best.g)}${hex(best.b)}`;
}

// 背景色に対して読みやすい文字色（明るい背景は濃い文字、暗い背景は白）
function readableTextColor(color) {
    let hex = color.slice(1);
    if (hex.length < 6) hex = hex.slice(0, 3).split("").map(c => c + c).join("");
    const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return luminance > 0.6 ? "#2b2b2b" : "#ffffff";
}

const app = Vue.createApp({
    data() {
        return {
            questions: [], // 質問データ
            types: {}, // タイプコード → カプ名
            captions: {}, // 結果の文章
            currentQuestionIndex: 0, // 表示中の質問（questions のインデックス）
            remainingTypes: [], // 残った診断結果候補
            isLoading: true, // データ読み込み中
            loadError: false, // データ読み込み失敗
            quizStarted: false, // 診断開始フラグ
            quizFinished: false, // 診断終了フラグ
            result: null, // 結果のカプ名
            resultTypeCode: null, // 結果のタイプコード
            resultImageError: false, // 結果画像が読み込めなかった
            questionHistory: [], // 出題履歴 { questIndex, answered, excludedTypes }
            nowQuestionIndex: 0, // 何問目か（0始まり）
            showTypeList: false, // 全カプ一覧を表示中
            listDetailCode: null, // 一覧で詳細を開いているカプ
            missingImages: {}, // 画像が読めなかったカプ
            edgeColors: {}, // カプ画像のふちの色（カプ名の背景色に使う）
            tapLocked: false, // 連打防止中
        };
    },
    computed: {
        currentQuestion() {
            return this.questions[this.currentQuestionIndex] || { question: "", options: [] };
        },
        // 全カプ一覧（質問シートに列があるカプ）
        typeList() {
            const typesInQuestions = new Set(
                this.questions.flatMap(question => question.options.flatMap(option => option.includedTypes))
            );
            return Object.keys(this.types)
                .filter(code => typesInQuestions.has(code))
                .map(code => ({
                    code,
                    name: this.types[code],
                    bgColor: this.capColor(code),
                }));
        },
        listDetail() {
            if (!this.listDetailCode) return null;
            const caption = this.captions[this.listDetailCode] || {};
            return {
                code: this.listDetailCode,
                name: this.types[this.listDetailCode],
                bgColor: this.capColor(this.listDetailCode),
                caption: caption.caption,
                recommendStory: caption.recommendStory,
            };
        },
        // 結果画面に出す「これまでの回答」
        answerHistory() {
            return this.questionHistory
                .filter(history => history.answered)
                .map(history => ({
                    question: this.questions[history.questIndex].question,
                    answer: history.answered.answer,
                    color: history.answered.color || "",
                }));
        },
        resultCaption() {
            return (this.resultTypeCode && this.captions[this.resultTypeCode]) || {};
        },
    },
    methods: {
        // カプ名の背景色：画像のふちの色 → シートの bgColor → グレー の順で使う
        capColor(code) {
            return this.edgeColors[code] || (this.captions[code] && this.captions[code].bgColor) || "#888888";
        },
        // 画像が読み込めたら、ふちの色を読み取って覚えておく
        readEdgeColor(code, event) {
            if (!code || this.edgeColors[code]) return;
            try {
                const color = imageEdgeColor(event.target);
                if (color) this.edgeColors[code] = color;
            } catch (error) {
                // 読み取れなくてもシートの色で表示を続ける
                console.warn("画像のふちの色を読み取れませんでした:", code, error);
            }
        },
        // ---- データ読み込み ----
        async loadData() {
            this.isLoading = true;
            this.loadError = false;

            const cachedQuestions = readCache("questionData");
            const cachedCaptions = readCache("captionData");
            const cachedTypes = readCache("typeData");

            try {
                const hasCache = cachedQuestions && cachedCaptions && cachedTypes;
                const [questions, captions, types] = hasCache
                    ? [cachedQuestions, cachedCaptions, cachedTypes]
                    : await this.fetchAllData();

                // 取得し直したときだけ保存する（キャッシュの期限を延ばさないため）
                if (!hasCache) {
                    writeCache("questionData", questions);
                    writeCache("captionData", captions);
                    writeCache("typeData", types);
                }

                this.questions = questions;
                this.captions = captions;
                this.types = types;
                this.isLoading = false;

                // 読み込み中にスタートが押されていたらここで開始する
                if (this.quizStarted && this.questionHistory.length === 0) {
                    this.beginQuiz();
                }
            } catch (error) {
                console.error("データの読み込みに失敗しました:", error);
                this.loadError = true;
            }
        },
        // スプレッドシート（失敗時はリポジトリ内のJSON）から全データを取得する
        async fetchAllData() {
            const baseTypes = (await fetchJson("code.json")).types;

            // キャプションシートに code とカップリング名があれば、カプ一覧にも追加する
            // （シートに行を足すだけで新しいカプを増やせるように）
            let captionCsv = null;
            try {
                captionCsv = await fetchText(CAPTION_CSV_URL);
            } catch (error) {
                console.warn("キャプションシートの読み込みに失敗しました:", error);
            }
            const types = { ...baseTypes, ...(captionCsv ? parseTypesFromCaptionCsv(captionCsv) : {}) };

            const [questions, captions] = await Promise.all([
                loadWithFallback(
                    async () => parseQuestionCsv(await fetchText(QUESTION_CSV_URL), types),
                    "question.json", "questions"),
                loadWithFallback(
                    async () => {
                        if (!captionCsv) throw new Error("キャプションシートを読み込めませんでした");
                        return parseCaptionCsv(captionCsv, types);
                    },
                    "captions.json", "captions"),
            ]);
            // 「有効」がOFFの質問は出さない（フォールバックJSONの enabled:false も同様）
            const activeQuestions = questions.filter(question => question.enabled !== false);
            if (activeQuestions.length === 0) throw new Error("有効な質問がありません");
            return [activeQuestions, captions, types];
        },
        retryLoad() {
            CACHE_KEYS.forEach(key => {
                try { sessionStorage.removeItem(`${key}_${CACHE_VERSION}`); } catch (e) { /* noop */ }
            });
            this.loadData();
        },

        // ---- 画面遷移 ----
        playSlide(direction) {
            const container = document.getElementById("app");
            container.classList.remove("slide-in-left", "slide-in-right");
            void container.offsetWidth; // アニメーションを再生し直すため強制的に再描画
            container.classList.add(direction === "left" ? "slide-in-left" : "slide-in-right");
        },
        startQuiz() {
            this.playSlide("right");
            this.quizStarted = true;
            if (!this.isLoading) {
                this.beginQuiz();
            }
        },
        beginQuiz() {
            // 質問シートに列があるカプだけを候補にする
            const typesInQuestions = new Set(
                this.questions.flatMap(question => question.options.flatMap(option => option.includedTypes))
            );
            this.remainingTypes = Object.keys(this.types).filter(type => typesInQuestions.has(type));
            this.questionHistory = [];
            this.nowQuestionIndex = 0;
            this.selectRandomQuestion();
        },

        // ---- 出題 ----
        pushQuestion(index) {
            this.currentQuestionIndex = index;
            window.scrollTo(0, 0);
            this.questionHistory.push({
                questIndex: index,
                answered: null,
                excludedTypes: [],
            });
        },
        // 最初の質問は全ての質問からランダムに選ぶ
        selectRandomQuestion() {
            if (this.questions.length === 0) {
                this.loadError = true;
                this.isLoading = true;
                return;
            }
            this.pushQuestion(Math.floor(Math.random() * this.questions.length));
        },
        // この質問に答えたあと、平均で何カプ残るか（小さいほど均等に分けられる）
        // 「どちらともいえない」は絞り込まないので計算に入れない
        expectedRemaining(question) {
            const counts = question.options
                .filter(option => !NEUTRAL_ANSWERS.includes(option.answer))
                .map(option => this.remainingTypes.filter(type => option.includedTypes.includes(type)).length);
            const total = counts.reduce((sum, count) => sum + count, 0);
            if (total === 0) return this.remainingTypes.length;
            return counts.reduce((sum, count) => sum + count * count, 0) / total;
        },
        // 次の質問を選ぶ
        selectNextQuestion() {
            const askedIndexes = new Set(this.questionHistory.map(history => history.questIndex));

            // 出題できる質問の条件
            // - まだ出題していない
            // - どの選択肢を選んでも候補が0にならない
            // - どれかの選択肢で候補が1つ以上減る（全く絞り込めない質問は出さない）
            const validQuestions = this.questions.filter((question, index) => {
                if (askedIndexes.has(index)) return false;
                const remainingCounts = question.options.map(option =>
                    this.remainingTypes.filter(type => option.includedTypes.includes(type)).length
                );
                const neverEmpty = remainingCounts.every(count => count > 0);
                const narrows = remainingCounts.some(count => count < this.remainingTypes.length);
                return neverEmpty && narrows;
            });

            if (validQuestions.length === 0) {
                this.calculateResult();
                return;
            }

            // 候補をなるべく均等に分けられる質問を優先する（カプごとの出やすさの偏りを減らすため）
            // 上位 CANDIDATE_POOL_SIZE 問からランダムに選び、毎回違う流れにする
            const ranked = validQuestions
                .map(question => ({ question, score: this.expectedRemaining(question), tieBreak: Math.random() }))
                .sort((a, b) => a.score - b.score || a.tieBreak - b.tieBreak);
            const pool = ranked.slice(0, CANDIDATE_POOL_SIZE);
            const selected = pool[Math.floor(Math.random() * pool.length)].question;

            this.pushQuestion(this.questions.indexOf(selected));
            this.nowQuestionIndex++;
        },

        // ---- 回答 ----
        // 回答ボタン・回答履歴の色分け用クラス
        // ボタン色を指定された回答は、色を直接指定する（未指定=従来の色）
        answerClass(answer, color) {
            if (color && COLOR_PATTERN.test(color)) return "answer-custom";
            if (answer === "はい") return "answer-yes";
            if (answer === "いいえ") return "answer-no";
            if (NEUTRAL_ANSWERS.includes(answer)) return "answer-neutral";
            return "answer-other";
        },
        answerStyle(color) {
            if (!color || !COLOR_PATTERN.test(color)) return null;
            return { "--answer-color": color, "--answer-text": readableTextColor(color) };
        },
        // 連打防止：ロック中なら false を返す。ロックできたら true
        acquireTapLock() {
            if (this.tapLocked) return false;
            this.tapLocked = true;
            setTimeout(() => { this.tapLocked = false; }, TAP_LOCK_MS);
            return true;
        },
        handleAnswer(selectedOption) {
            if (!this.acquireTapLock()) return;
            const history = this.questionHistory[this.nowQuestionIndex];
            const isNeutral = NEUTRAL_ANSWERS.includes(selectedOption.answer);

            // 実際に除外したタイプだけを記録する（「戻る」で正しく復元するため）
            const excludedTypes = isNeutral
                ? []
                : this.remainingTypes.filter(type => !selectedOption.includedTypes.includes(type));

            history.answered = selectedOption;
            history.excludedTypes = excludedTypes;
            this.remainingTypes = this.remainingTypes.filter(type => !excludedTypes.includes(type));

            this.playSlide("right");

            // 候補が1つ以下になったら終了
            if (this.remainingTypes.length <= 1) {
                this.calculateResult();
                return;
            }
            this.selectNextQuestion();
        },
        goBack() {
            if (this.nowQuestionIndex === 0) return;
            if (!this.acquireTapLock()) return;

            // 今の質問を履歴から消し、一つ前の質問に戻る
            this.questionHistory.pop();
            this.nowQuestionIndex--;

            const previous = this.questionHistory[this.nowQuestionIndex];
            this.currentQuestionIndex = previous.questIndex;

            // 一つ前の回答で除外したタイプを復元
            const restored = previous.excludedTypes.filter(type => !this.remainingTypes.includes(type));
            this.remainingTypes = [...this.remainingTypes, ...restored];
            previous.answered = null;
            previous.excludedTypes = [];

            this.playSlide("left");
        },

        // ---- 結果 ----
        calculateResult() {
            if (this.remainingTypes.length === 0) {
                // 絞り込み結果が0件
                this.resultTypeCode = null;
                this.result = "該当なし";
            } else {
                // 1件ならそれ、複数ならランダムでどれかを出す
                const index = Math.floor(Math.random() * this.remainingTypes.length);
                this.resultTypeCode = this.remainingTypes[index];
                this.result = this.types[this.resultTypeCode];
            }
            this.resultImageError = false;
            this.quizFinished = true;
            window.scrollTo(0, 0);
        },
        // 診断の途中でトップ画面に戻る
        backToTop() {
            if (this.nowQuestionIndex > 0 && !window.confirm("診断を中断してトップに戻りますか？")) return;
            this.resetQuiz();
            this.playSlide("left");
            window.scrollTo(0, 0);
        },
        resetQuiz() {
            this.currentQuestionIndex = 0;
            this.remainingTypes = [];
            this.result = null;
            this.resultTypeCode = null;
            this.resultImageError = false;
            this.quizFinished = false;
            this.quizStarted = false;
            this.questionHistory = [];
            this.nowQuestionIndex = 0;
        },

        // ---- 全カプ一覧 ----
        openTypeList() {
            this.showTypeList = true;
            this.listDetailCode = null;
            window.scrollTo(0, 0);
        },
        closeTypeList() {
            this.showTypeList = false;
            this.listDetailCode = null;
            window.scrollTo(0, 0);
        },

        shareOnTwitter() {
            const baseUrl = "https://twitter.com/intent/tweet";
            const text = `【リョ受けカプ診断】あなたへのおすすめリョ受けカプは:『${this.result}』 #リョ受けカプ診断`;
            const url = encodeURIComponent(window.location.origin + window.location.pathname);
            const tweetUrl = `${baseUrl}?text=${encodeURIComponent(text)}&url=${url}`;
            window.open(tweetUrl, "_blank", "noopener,noreferrer");
        },
    },
    watch: {
        // 一覧の詳細を開いている間は後ろの画面をスクロールさせない
        listDetailCode(code) {
            document.body.classList.toggle("modal-open", !!code);
        },
    },
    mounted() {
        this.loadData();
    },
});

app.mount("#app");
