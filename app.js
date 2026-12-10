const API_URL = "https://script.google.com/macros/s/AKfycbxUVBvlse7rJWYvLlp2w1UkDmGxuyydXPW3Sw_pr2lQgnAlbcDy6oK1udA36lpJViHw/exec";

// 絞り込みをしない「どちらともいえない」系の回答
const NEUTRAL_ANSWERS = ["どちらともいえない"];

// JSONを取得する（失敗したら例外）
async function fetchJson(url) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Network response was not ok: ${response.status} ${response.statusText}`);
    }
    return response.json();
}

// APIから取得し、失敗したらリポジトリ内のJSONを使う
async function fetchWithFallback(apiUrl, localUrl, key) {
    try {
        const data = await fetchJson(apiUrl);
        if (data && data[key]) return data[key];
        throw new Error(`API response has no "${key}"`);
    } catch (error) {
        console.warn(`API取得に失敗したためローカルデータを使用します (${key}):`, error);
        const data = await fetchJson(localUrl);
        return data[key];
    }
}

// sessionStorage を安全に読み書きする
function readCache(key) {
    try {
        const value = sessionStorage.getItem(key);
        return value ? JSON.parse(value) : null;
    } catch (error) {
        return null;
    }
}

function writeCache(key, value) {
    try {
        sessionStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
        // キャッシュできなくても動作は続ける
    }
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
        };
    },
    computed: {
        currentQuestion() {
            return this.questions[this.currentQuestionIndex] || { question: "", options: [] };
        },
        resultCaption() {
            return (this.resultTypeCode && this.captions[this.resultTypeCode]) || {};
        },
    },
    methods: {
        // ---- データ読み込み ----
        async loadData() {
            this.isLoading = true;
            this.loadError = false;

            const cachedQuestions = readCache("questionData");
            const cachedCaptions = readCache("captionData");
            const cachedTypes = readCache("typeData");

            try {
                const [questions, captions, types] = await Promise.all([
                    cachedQuestions || fetchWithFallback(`${API_URL}?type=question`, "question.json", "questions"),
                    cachedCaptions || fetchWithFallback(`${API_URL}?type=caption`, "captions.json", "captions"),
                    cachedTypes || fetchJson("code.json").then(data => data.types),
                ]);

                writeCache("questionData", questions);
                writeCache("captionData", captions);
                writeCache("typeData", types);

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
        retryLoad() {
            ["questionData", "captionData", "typeData"].forEach(key => {
                try { sessionStorage.removeItem(key); } catch (e) { /* noop */ }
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
            this.remainingTypes = Object.keys(this.types);
            this.questionHistory = [];
            this.nowQuestionIndex = 0;
            this.selectRandomQuestion();
        },

        // ---- 出題 ----
        pushQuestion(index) {
            this.currentQuestionIndex = index;
            this.questionHistory.push({
                questIndex: index,
                answered: null,
                excludedTypes: [],
            });
        },
        // 最初の質問は全ての質問からランダムに選ぶ
        selectRandomQuestion() {
            this.pushQuestion(Math.floor(Math.random() * this.questions.length));
        },
        // 次の質問を選ぶ
        selectNextQuestion() {
            const askedIndexes = new Set(this.questionHistory.map(history => history.questIndex));

            // まだ出題しておらず、どの選択肢を選んでも候補が0にならない質問だけを候補にする
            const validQuestions = this.questions.filter((question, index) => {
                if (askedIndexes.has(index)) return false;
                return question.options.every(option =>
                    this.remainingTypes.some(type => option.includedTypes.includes(type))
                );
            });

            if (validQuestions.length === 0) {
                this.calculateResult();
                return;
            }

            const scored = validQuestions.map(question => ({
                question,
                score: this.calculateQuestionScore(question),
            }));
            const maxScore = Math.max(...scored.map(q => q.score));
            const bestQuestions = scored.filter(q => q.score === maxScore);
            const selected = bestQuestions[Math.floor(Math.random() * bestQuestions.length)].question;

            this.pushQuestion(this.questions.indexOf(selected));
            this.nowQuestionIndex++;
        },
        // 質問の選択の重みを計算
        calculateQuestionScore(question) {
            let coverage = 0;
            let eliminationRisk = 0;

            question.options.forEach(option => {
                const included = option.includedTypes.filter(type => this.remainingTypes.includes(type));
                // カバー率: この選択肢でカバーされる remainingTypes の数
                coverage += included.length;
                // 排除リスク: この選択肢で remainingTypes がゼロになる
                if (included.length === 0) {
                    eliminationRisk += 1;
                }
            });
            // カバー率が高く、排除リスクが低い質問ほどスコアが高い
            return coverage - eliminationRisk * 5;
        },

        // ---- 回答 ----
        handleAnswer(selectedOption) {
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

        shareOnTwitter() {
            const baseUrl = "https://twitter.com/intent/tweet";
            const text = `【リョ受けカプ診断】あなたへのおすすめリョ受けカプは:『${this.result}』 #リョ受けカプ診断`;
            const url = encodeURIComponent(window.location.href);
            const tweetUrl = `${baseUrl}?text=${encodeURIComponent(text)}&url=${url}`;
            window.open(tweetUrl, "_blank");
        },
    },
    mounted() {
        this.loadData();
    },
});

app.mount("#app");
