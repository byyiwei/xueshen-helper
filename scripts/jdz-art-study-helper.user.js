// ==UserScript==
// @name         景德镇艺术-学习助手
// @namespace    https://github.com/jdzvuacj
// @version      4.2.2
// @description  景德镇艺术职业学院 学习平台助手：自动播放、自定义倍速、自动下一节、考试/作业自动答题、AI云端答题、学习记录、日志面板、账号登录
// @author       IPYIWEI
// @match        *://*.o-learn.cn/*
// @connect      xs.openget.cn
// @connect      *.o-learn.cn
// @connect      stream-*.webtrn.cn
// @connect      *.webtrn.cn
// @connect      *
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @run-at       document-start
// @license      MIT
// @updateURL    https://raw.githubusercontent.com/byyiwei/xueshen-helper/main/scripts/jdz-art-study-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/byyiwei/xueshen-helper/main/scripts/jdz-art-study-helper.user.js
// ==/UserScript==

(function () {
    'use strict';

    /* ======================== 配置 ======================== */
    const CONFIG = {
        retryInterval: 3000,      // 定期扫描兜底间隔(ms)
        quizInterval: 2000,       // 答题轮询间隔(ms)
        logMax: 200,              // 日志面板最大条数
        backendBase: 'https://xs.openget.cn',
    };

    /* ======================== 持久化存储 ======================== */
    const STORE_KEY = 'jdz-art-settings-v4';
    let store = {
        account: { username: '', token: '', scriptKey: '' },
        tasks: { exam: false, quiz: false, video: true },
        mutePlayback: true,
    };
    function loadStore() {
        try {
            const raw = GM_getValue(STORE_KEY, '');
            if (raw) {
                const saved = JSON.parse(raw);
                const tasks = saved && saved.tasks || {};
                if (saved && saved.account) store.account = saved.account;
                if (saved && typeof saved.mutePlayback === 'boolean') store.mutePlayback = saved.mutePlayback;
                for (const key of Object.keys(store.tasks)) {
                    if (typeof tasks[key] === 'boolean') store.tasks[key] = tasks[key];
                }
                // 不再载入或保留自动交卷和视频接管开关。
                saveStore();
            }
        } catch (e) { /* ignore */ }
    }
    function saveStore() {
        try { GM_setValue(STORE_KEY, JSON.stringify(store)); } catch (e) { /* ignore */ }
    }

    /* ======================== 状态 ======================== */
    let state = {
        currentVideo: null,
    };

    /* ======================== 日志 ======================== */
    const logStore = { list: [] };
    function log(...args) {
        const msg = args.map(a => {
            if (typeof a === 'string') return a;
            if (a instanceof Element) {
                const id = a.id ? `#${a.id}` : '';
                const cls = typeof a.className === 'string' && a.className.trim() ? `.${a.className.trim().split(/\s+/).join('.')}` : '';
                return `<${a.tagName.toLowerCase()}${id}${cls}>`;
            }
            if (a instanceof Error) return `${a.name}: ${a.message}`;
            if (a && typeof a === 'object') {
                const s = JSON.stringify(a);
                return s && s.length > 120 ? s.slice(0, 120) + '…' : s;
            }
            return String(a);
        }).join(' ');
        logStore.list.push({ time: new Date(), msg });
        if (logStore.list.length > CONFIG.logMax) logStore.list.shift();
        console.log('%c[景德镇艺术助手]', 'color:#4CAF50;font-weight:bold', msg);
        renderLogPanel();
    }

    /* ======================== 学习记录 ======================== */
    const RECORD_KEY = 'jdz-art-records';
    let records = [];
    function loadRecords() {
        try { records = JSON.parse(localStorage.getItem(RECORD_KEY)) || []; }
        catch (e) { records = []; }
    }
    function saveRecords() {
        try { localStorage.setItem(RECORD_KEY, JSON.stringify(records)); }
        catch (e) { /* ignore */ }
    }
    function getRecordKey(video) {
        return video.currentSrc || video.src || location.href;
    }
    function ensureRecord(video) {
        const key = getRecordKey(video);
        let rec = records.find(r => r.key === key);
        if (!rec) {
            rec = {
                key,
                title: document.title || key,
                firstTime: Date.now(),
                watched: 0,
                done: false,
                lastSeen: Date.now(),
            };
            records.unshift(rec);
            saveRecords();
        } else {
            rec.lastSeen = Date.now();
        }
        return rec;
    }
    function formatDuration(sec) {
        sec = Math.floor(sec);
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = sec % 60;
        return h ? `${h}时${m}分` : m ? `${m}分${s}秒` : `${s}秒`;
    }
    function formatTime(ts) {
        const d = new Date(ts);
        return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
    function safeText(s) {
        return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    /* ======================== 后端 API ======================== */
    function backendRequest(path, { method = 'GET', data = null, token = '' } = {}) {
        return new Promise((resolve) => {
            const headers = { 'Content-Type': 'application/json' };
            if (token) headers['Authorization'] = 'Bearer ' + token;
            GM_xmlhttpRequest({
                url: CONFIG.backendBase + path,
                method,
                headers,
                data: data ? JSON.stringify(data) : undefined,
                timeout: 20000,
                onload: (res) => {
                    try { resolve(JSON.parse(res.responseText || '{}')); }
                    catch (e) { resolve({ code: 500, msg: '响应解析失败' }); }
                },
                onerror: () => resolve({ code: 500, msg: '无法连接本地后端' }),
                ontimeout: () => resolve({ code: 500, msg: '后端请求超时' }),
            });
        });
    }
    async function sha256Text(text) {
        const enc = new TextEncoder();
        const buf = await crypto.subtle.digest('SHA-256', enc.encode(text || ''));
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    async function backendLogin(username, password) {
        const hash = await sha256Text(password);
        const res = await backendRequest('/api/auth/login', { method: 'POST', data: { username, password_hash: hash } });
        if (res.code !== 200 || !res.token) return { ok: false, msg: res.msg || '登录失败' };
        // 同步脚本密钥
        const keyRes = await backendRequest('/api/user/script-key', { token: res.token });
        if (keyRes.code === 200 && keyRes.script_key) {
            stopTasks();
            store.account = { username, token: res.token, scriptKey: keyRes.script_key };
            saveStore();
            return { ok: true, msg: '登录成功并已同步密钥', scriptKey: keyRes.script_key };
        }
        return { ok: false, msg: '登录成功但密钥获取失败，请到用户中心手动复制' };
    }
    async function backendProfile() {
        const token = store.account.scriptKey || store.account.token;
        if (!token) return null;
        const res = await backendRequest('/api/user/profile', { token });
        if (res.code === 200 && res.profile) return res.profile;
        return null;
    }
    async function refreshAccountBadge() {
        try {
            const prof = await backendProfile();
            if (prof) {
                store.account.profile = {
                    points_balance: prof.active_member ? null : Number(prof.points_balance || 0),
                    active_member: !!prof.active_member,
                    member_until: prof.member_until || '',
                };
                saveStore();
            }
        } catch (e) { /* ignore */ }
        if (loginStatusEl) updateLoginStatus();
    }
    function formatQuotaText() {
        const p = store.account.profile;
        if (!p) return '';
        if (p.active_member) return ` · 🎉包月不限题数`;
        if (p.points_balance === null || p.points_balance === undefined) return '';
        return ` · 剩余 ${p.points_balance} 题`;
    }
    // 任务停止后拒绝任何后续请求或写入；同页本次加载不自动重跑。
    const activeTasks = Object.create(null);
    const attemptedPages = { exam: new Set(), quiz: new Set() };
    let taskPageActive = true;
    const STOPPED = '任务已停止';
    const POLL_LIMIT = 20;
    const POLL_WINDOW_MS = 120000;

    function taskAllowed(task) {
        return taskPageActive && !!task && store.tasks[task.kind] === true &&
            task.account === store.account && task.url === location.href && !task.controller.signal.aborted;
    }

    function stopTask(kind) {
        const task = activeTasks[kind];
        if (task) task.controller.abort();
    }

    function stopTasks() {
        stopTask('exam');
        stopTask('quiz');
    }

    function runTaskOnce(kind, run) {
        const pages = attemptedPages[kind];
        const url = location.href;
        const account = store.account;
        if (!taskPageActive || !store.tasks[kind] || !account || !(account.scriptKey || account.token) ||
            activeTasks.exam || activeTasks.quiz || pages.has(url) || pages.size >= 50) return;
        pages.add(url);
        const task = { kind, url, account, controller: new AbortController() };
        activeTasks[kind] = task;
        Promise.resolve().then(() => {
            if (taskAllowed(task)) return run(task);
        }).catch(() => {
            if (taskAllowed(task)) log('任务中断，未自动重试');
        }).finally(() => {
            if (activeTasks[kind] === task) delete activeTasks[kind];
        });
    }

    function waitForTask(task, ms) {
        return new Promise(resolve => {
            if (!taskAllowed(task)) { resolve(false); return; }
            const signal = task.controller.signal;
            const finish = () => {
                clearTimeout(timer);
                signal.removeEventListener('abort', finish);
                resolve(taskAllowed(task));
            };
            const timer = setTimeout(finish, ms);
            signal.addEventListener('abort', finish, { once: true });
        });
    }

    function taskRequest(task, options) {
        return new Promise(resolve => {
            if (!taskAllowed(task)) { resolve({ error: STOPPED }); return; }
            const signal = task.controller.signal;
            let handle, settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', stop);
                resolve(taskAllowed(task) ? value : { error: STOPPED });
            };
            const stop = () => {
                finish({ error: STOPPED });
                try { handle?.abort(); } catch (e) { /* ignore */ }
            };
            signal.addEventListener('abort', stop, { once: true });
            try {
                handle = GM_xmlhttpRequest({
                    ...options,
                    onload: response => finish({ response }),
                    onerror: () => finish({ error: '无法连接后端' }),
                    ontimeout: () => finish({ error: '后台任务查询超时' }),
                    onabort: () => finish({ error: STOPPED }),
                });
            } catch (e) { finish({ error: '无法连接后端' }); }
        });
    }

    async function callAnswer(task, questionPayload, { u = '' } = {}) {
        const token = task.account.scriptKey || task.account.token;
        const authorization = { Authorization: 'Bearer ' + token };
        const post = await taskRequest(task, {
            url: CONFIG.backendBase + '/api/v1/cx?v=xs-5.0',
            method: 'POST',
            headers: { ...authorization, 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            data: 'question=' + encodeURIComponent(JSON.stringify(questionPayload))
                + '&u=' + encodeURIComponent(u) + '&model_mode=auto&async=1',
            timeout: 300000,
        });
        if (post.error) return { ok: false, msg: post.error };
        if (!taskAllowed(task)) return { ok: false, msg: STOPPED };

        let obj;
        try {
            obj = JSON.parse(post.response.responseText || '{}');
            if (obj.code === 202 && obj.data && obj.data.task_id) {
                const taskId = encodeURIComponent(obj.data.task_id);
                const deadline = Date.now() + POLL_WINDOW_MS;
                for (let tries = 0; obj.code === 202 && tries < POLL_LIMIT; tries++) {
                    const delay = Math.min(3000 + tries * 500, 10000);
                    const remaining = deadline - Date.now();
                    if (remaining <= delay) break;
                    if (!await waitForTask(task, delay)) return { ok: false, msg: STOPPED };
                    const timeout = Math.min(deadline - Date.now(), 15000);
                    if (timeout <= 0) break;
                    const poll = await taskRequest(task, {
                        url: CONFIG.backendBase + '/api/v1/cx/task?task_id=' + taskId,
                        method: 'GET',
                        headers: authorization,
                        timeout,
                    });
                    if (poll.error) return { ok: false, msg: poll.error };
                    if (!taskAllowed(task)) return { ok: false, msg: STOPPED };
                    obj = JSON.parse(poll.response.responseText || '{}');
                }
            }
        } catch (e) { return { ok: false, msg: '后台任务响应解析失败' }; }
        if (obj.code === 202) return { ok: false, msg: '后台任务等待超时，已停止查询' };
        if (obj.code === 401) return { ok: false, msg: '登录态失效，请重新登录用户中心' };
        if (obj.code !== 200 || !obj.data) return { ok: false, msg: obj.msg || '未命中' };
        if (!taskAllowed(task)) return { ok: false, msg: STOPPED };
        if (obj.data.remainCount !== undefined || obj.data.profile) {
            const prof = obj.data.profile || {};
            const old = task.account.profile || {};
            const isActive = !!(prof.active_member !== undefined ? prof.active_member : old.active_member);
            task.account.profile = {
                points_balance: isActive ? null : Number(prof.points_balance !== undefined ? prof.points_balance : obj.data.remainCount),
                active_member: isActive,
                member_until: prof.member_until || old.member_until || '',
            };
            saveStore();
            if (loginStatusEl) updateLoginStatus();
        }
        return { ok: true, data: obj.data, msg: obj.msg || (obj.data.bank ? '题库命中' : obj.data.cache ? '缓存命中' : 'AI回答') };
    }

    /* ======================== 图片转 base64 ======================== */
    async function downloadImageAsDataURL(task, url) {
        const item = await taskRequest(task, { url, method: 'GET', responseType: 'arraybuffer', timeout: 30000 });
        if (item.error || !taskAllowed(task)) return null;
        try {
            const res = item.response;
            const bytes = new Uint8Array(res.response);
            let binary = '';
            const chunk = 0x8000;
            for (let i = 0; i < bytes.length; i += chunk) {
                binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
            }
            const type = (res.responseHeaders.match(/content-type:\s*([^\s;\r\n]+)/i) || [])[1] || 'image/jpeg';
            return 'data:' + type + ';base64,' + btoa(binary);
        } catch (e) { return null; }
    }

    let videoObserver = null;
    let videoScanTimer = null;
    let videoUiTimer = null;
    let stopVideoRecord = null;
    let videoRecord = null;

    function unbindVideo() {
        if (stopVideoRecord) stopVideoRecord();
        stopVideoRecord = null;
        videoRecord = null;
        state.currentVideo = null;
    }

    function bindVideo(video) {
        if (!store.tasks.video || video === state.currentVideo) return;
        unbindVideo();
        state.currentVideo = video;
        const onEnded = () => {
            if (!store.tasks.video || state.currentVideo !== video || !videoRecord) return;
            videoRecord.done = true;
            saveRecords();
            renderRecordPanel();
            updateUI();
        };
        video.addEventListener('ended', onEnded);
        stopVideoRecord = () => video.removeEventListener('ended', onEnded);
        updateUI();
    }

    /* ======================== 考试自动答题 ======================== */
    const JUDGE_OPTIONS = { 0: '正确', 1: '错误' };

    function isExamPage() {
        return /examflow_index|examflow|examPaper|examQuestion/i.test(location.href)
            || !!document.getElementById('paperSheet')
            || !!document.querySelector('.exam_page, #examPage');
    }

    /* ---- 答案解析：把后端返回文本解析为 字母列表 或 判断题 目标值 ---- */
    function parseAnswerText(text, type) {
        text = String(text || '').trim();
        if (!text) return null;
        const isJudge = type === '判断题' || type === 'judge';
        if (isJudge) {
            const correct = /正确|true|对|yes|right|^1\b|^1$/.test(text);
            const wrong = /错误|false|错|no|^0\b|^0$/.test(text);
            const target = correct && !wrong ? '0' : wrong ? '1' : null;
            return target === null ? null : { judge: target };
        }
        // 多选题/单选题：提取字母，兼容 "答案：ABC"、"A、文本,B、文本"、"A,B,C"
        const letters = text.match(/[A-F]/gi) || [];
        if (letters.length) {
            const unique = [];
            for (const l of letters) {
                const u = l.toUpperCase();
                if (!unique.includes(u)) unique.push(u);
            }
            return { letters: unique };
        }
        // 数字索引 1,2,3
        const nums = text.match(/\d+/g) || [];
        if (nums.length) return { letters: nums.map(n => String.fromCharCode(64 + parseInt(n, 10))) };
        return null;
    }

    /* ---- 双结构题目解析 ----
       结构A(纯文本): #qContent{N} > .divQuestionTitle .q-title-text + .questionOptions .q_option(input + .a11y-option)
       结构B(图片/旧): #paperSheet > .set-group > .set-item (.score + a.option / label.exam_radio + 题干图片)
    */
    function getExamQuestions() {
        const result = [];
        // 结构A：qContent{N}
        const qContents = document.querySelectorAll('.exam_page .q_content, #examPage .q_content, div.q_content[id^="qContent"]');
        if (qContents.length) {
            qContents.forEach(qc => {
                const idMatch = (qc.id || '').match(/qContent(\d+)/);
                const titleEl = qc.querySelector('.q-title-text');
                const title = titleEl ? (titleEl.textContent || '').replace(/\s+/g, ' ').trim() : '';
                const qidInput = qc.querySelector('input[name="quesId"]');
                const qid = qidInput ? qidInput.value : '';
                const typeEl = qc.querySelector('.divQuestionTitle');
                const typeName = typeEl ? (typeEl.getAttribute('data-q-type-name') || '') : '';
                const opts = [];
                qc.querySelectorAll('.q_option').forEach(op => {
                    const input = op.querySelector('input[type=radio], input[type=checkbox]');
                    const clickable = op.querySelector('.a11y-option') || op.querySelector('.radio_off') || op.querySelector('.checkbox_off') || op;
                    const labelEl = clickable;
                    const labelText = (labelEl.textContent || '').replace(/\s+/g, ' ').trim();
                    const optLetter = clickable.getAttribute && (clickable.getAttribute('data-option-label') || '');
                    const inputVal = input ? input.value : '';
                    const checked = input ? !!input.checked : false;
                    opts.push({ text: labelText, el: clickable, input, value: inputVal, letter: optLetter, checked });
                });
                const imgs = Array.from(qc.querySelectorAll('img'));
                const imgSrcs = imgs.map(img => img.src || img.getAttribute('data-src') || '').filter(Boolean);
                if (idMatch) {
                    result.push({
                        num: parseInt(idMatch[1], 10),
                        type: typeName,
                        title,
                        qid,
                        opts,
                        judges: typeName === '判断题' ? opts.map((o, i) => ({ value: o.value, text: o.text, el: o.el })) : [],
                        stemText: title,
                        imgSrcs,
                        el: qc,
                        mode: 'A',
                        isJudge: typeName === '判断题',
                    });
                }
            });
            if (result.length) return result;
        }
        // 结构B：paperSheet set-item
        const sheet = document.getElementById('paperSheet');
        if (!sheet) return [];
        const items = sheet.querySelectorAll('.set-item');
        items.forEach((item, i) => {
            const scoreEl = item.querySelector('.score');
            const numMatch = scoreEl ? (scoreEl.textContent || '').match(/(\d+)/) : null;
            if (!numMatch) return;
            const num = parseInt(numMatch[1], 10);
            const opts = [];
            item.querySelectorAll('a.option').forEach(o => {
                opts.push({ text: (o.textContent || '').trim(), el: o, letter: (o.getAttribute('data-option-label') || (o.textContent || '').trim()).toUpperCase() });
            });
            const radioEls = item.querySelectorAll('label.exam_radio');
            const judges = [];
            radioEls.forEach(label => {
                const input = label.querySelector('input[type=radio]');
                judges.push({ value: input ? input.value : '', text: (label.textContent || '').trim(), el: label });
            });
            const stemEl = item.querySelector('.stem, [class*="stem"], .fl, .question-content, [class*="question"]');
            const stemText = stemEl ? (stemEl.textContent || '').replace(/\s+/g, ' ').trim() : '';
            const imgs = item.querySelectorAll('img');
            const imgSrcs = Array.from(imgs).map(img => img.src || img.getAttribute('data-src') || '').filter(Boolean);
            result.push({ num, opts, judges, stemText, imgSrcs, el: item, mode: 'B', isJudge: judges.length > 0, type: judges.length ? '判断题' : (opts.length ? '单选题' : '') });
        });
        return result;
    }

    /* ---- 选项文本匹配：模型可能直接返回选项内容（如"发展"）而非字母 ---- */
    function matchOptionTextToLetters(q, answer) {
        const clean = (s) => String(s || '')
            .replace(/^[A-F][、.．)）:：]\s*/i, '')
            .replace(/^答案[:：]\s*/i, '')
            .replace(/^选项[:：]\s*/i, '')
            .replace(/\s+/g, '').trim();
        const ans = clean(answer).toLowerCase();
        if (!ans) return [];
        const isSingle = /单选/.test(q.type || '') || (q.opts[0] && q.opts[0].input && q.opts[0].input.type === 'radio');
        const found = [];
        q.opts.forEach((o, idx) => {
            const optText = clean(o.text || o.textContent || '').toLowerCase();
            if (!optText) return;
            const hit = optText === ans || optText.includes(ans) || (ans.length >= 2 && ans.includes(optText));
            if (hit) {
                const letter = o.letter ? o.letter.toUpperCase() : String.fromCharCode(65 + idx);
                if (!found.includes(letter)) found.push(letter);
            }
        });
        return isSingle ? found.slice(0, 1) : found;
    }

    /* ---- 单题填答：兼容两套结构 ---- */
    function fillExamAnswer(q, answer) {
        const parsed = parseAnswerText(answer, q.type);
        // 判断题
        if (q.isJudge) {
            let targetValue = parsed ? parsed.judge : null;
            // 模型可能返回字母（A=正确/第一个选项，B=错误/第二个选项），按选项顺序映射
            if (targetValue === null) {
                const letterMatch = String(answer || '').match(/\b([A-F])\b/i);
                if (letterMatch) {
                    const idx = letterMatch[1].toUpperCase().charCodeAt(0) - 65;
                    const list = q.mode === 'A' ? q.opts : q.judges;
                    if (list && list[idx] !== undefined) targetValue = String(list[idx].value);
                }
            }
            if (targetValue === null) return false;
            if (q.mode === 'A') {
                // 结构A: 通过全局 renderCheckboxOrRadioByLabel(num, qid, idx) 或点击
                let clicked = false;
                q.opts.forEach((o, idx) => {
                    if (String(o.value) === targetValue && !o.input.checked) {
                        const fn = window.renderCheckboxOrRadioByLabel;
                        if (typeof fn === 'function') {
                            try { fn(String(q.num), q.qid, String(idx)); clicked = true; } catch (e) {}
                        } else {
                            o.el.click();
                            clicked = true;
                        }
                    }
                });
                return clicked;
            }
            // 结构B
            for (const j of q.judges) {
                if (String(j.value) === targetValue) {
                    j.el.classList.add('r_on');
                    if (typeof renderCheckboxOrRadio === 'function') {
                        try { renderCheckboxOrRadio(q.num, q.el.querySelector('.wrap') ? q.el.querySelector('.wrap').id : '', JSON.stringify(targetValue)); } catch (e) {}
                    }
                    const input = j.el.querySelector('input[type=radio]');
                    if (input) input.checked = true;
                    return true;
                }
            }
            return false;
        }
        // 选择题（单选/多选）
        let letters = parsed ? (parsed.letters || []) : [];
        // 答案没含字母时，尝试按选项文本匹配（模型可能直接返回选项内容）
        if (!letters.length) {
            letters = matchOptionTextToLetters(q, answer);
        }
        if (!letters.length) return false;
        let clicked = 0;
        q.opts.forEach((o, idx) => {
            // 计算该选项对应的字母（数据里可能已有 letter，否则用索引）
            const letter = o.letter ? o.letter.toUpperCase() : String.fromCharCode(65 + idx);
            const want = letters.includes(letter);
            if (want && !o.checked) {
                if (q.mode === 'A' && typeof window.renderCheckboxOrRadioByLabel === 'function') {
                    try { window.renderCheckboxOrRadioByLabel(String(q.num), q.qid, String(idx)); clicked++; } catch (e) {}
                } else {
                    o.el.click();
                    clicked++;
                }
            }
        });
        return clicked >= 0;
    }

    function formatAnswerForLog(raw) {
        // 清理答案文本：只保留有效字母（或 正确/错误），去掉 "答案：" 等前缀
        const s = String(raw || '').trim();
        if (!s) return '';
        const judge = s.match(/正确|错误|对|错/);
        if (judge) return judge[0];
        const letters = s.match(/[A-F]/gi);
        if (letters && letters.length) return letters.map(l => l.toUpperCase()).join('');
        return s.slice(0, 20);
    }

    function formatModelForLog(model) {
        const m = String(model || '');
        if (!m) return '';
        // 去掉厂商前缀 tencent/ qwen/ deepseek/ 等，只留模型名
        const seg = m.split('/').pop();
        return seg.slice(0, 24);
    }

    async function answerExamQuestion(task, q) {
        let payload = { question: q.stemText || q.title, type: q.type || (q.isJudge ? 'judge' : 'single') };
        if (q.opts.length) payload.options = q.opts.map(o => o.text);
        // 图片题：下载图片
        const dataURLs = [];
        for (const src of q.imgSrcs) {
            if (!taskAllowed(task)) return { ok: false, msg: STOPPED };
            const dataUrl = await downloadImageAsDataURL(task, src);
            if (dataUrl) dataURLs.push(dataUrl);
        }
        if (dataURLs.length) payload.images = dataURLs;
        if (!q.stemText && !dataURLs.length) return { ok: false, msg: '题目为空' };
        log(`📝 [${q.num}题] 调后端获取答案...`);
        const res = await callAnswer(task, payload, { u: task.account.username || '' });
        if (!taskAllowed(task)) return { ok: false, msg: STOPPED };
        if (!res.ok) return res;
        return { ok: true, answer: res.data.answer, model: res.data.model, msg: res.msg || '' };
    }

    /* ---- 整页图片试卷模式 ----
       试卷题干是整页大图（#docImagesViewArea 下 .cont > img），一张图含多道题。
       逐张图调用后端视觉模型，返回 JSON: [{"num":1,"answer":"A"}, ...]，再逐题填答。
       扣点按实际 API 调用次数（每张图一次调用扣1点，包月不扣）。
    */
    function extractImagePages() {
        const area = document.getElementById('docImagesViewArea');
        if (!area) return [];
        const srcs = [];
        area.querySelectorAll('img').forEach(img => {
            const s = img.src || img.getAttribute('data-src') || '';
            if (s && /(\.jpe?g|\.png|\.gif|\.webp)(\?|$)/i.test(s)) srcs.push(s);
        });
        // 若 docImagesViewArea 为空，退回找页面里非主题的整页大图
        if (!srcs.length) {
            document.querySelectorAll('img').forEach(img => {
                const s = img.src || '';
                if (s && /preview-office-convert|resourcePath|upload/.test(s) && img.naturalWidth > 300) srcs.push(s);
            });
        }
        return srcs;
    }

    function parseImagePageAnswers(text) {
        // 兼容: [{"num":1,"answer":"A"},...] / {1:"A",...} / 逐行 "1.A"
        const raw = String(text || '').trim();
        if (!raw) return null;
        try {
            const arr = JSON.parse(raw);
            if (Array.isArray(arr)) {
                const map = {};
                arr.forEach(item => {
                    const num = parseInt(item.num !== undefined ? item.num : item.index, 10);
                    if (num && item.answer !== undefined) map[num] = String(item.answer).trim();
                });
                return map;
            }
            if (typeof arr === 'object') {
                const map = {};
                Object.keys(arr).forEach(k => {
                    const num = parseInt(k, 10);
                    if (num) map[num] = String(arr[k]).trim();
                });
                return map;
            }
        } catch (e) { /* not pure json */ }
        const map = {};
        // 兼容 "1.A 2.B 3.C" 或 "1、A" 等
        const re = /(\d{1,3})\s*[.、:：)）]\s*([A-F]+|正确|错误)/gi;
        let m;
        while ((m = re.exec(raw))) map[parseInt(m[1], 10)] = m[2].toUpperCase();
        return Object.keys(map).length ? map : null;
    }

    async function answerImagePages(task) {
        const pages = extractImagePages();
        if (!pages.length) return false;
        log(`🖼️ 检测到整页图片型试卷，共 ${pages.length} 张整页图，开始识别...`);
        // 等待 set-item 渲染（填答需要）
        let items = [];
        for (let i = 0; i < 10; i++) {
            items = getExamQuestions();
            if (items.length) break;
            if (!await waitForTask(task, 1000)) return;
        }
        if (!items.length) {
            log('⚠️ 图片已找到但题目选项未渲染');
            return false;
        }
        const byNum = {};
        items.forEach(q => { byNum[q.num] = q; });
        let filledCount = 0;
        for (let p = 0; p < pages.length; p++) {
            log(`🖼️ [第${p + 1}/${pages.length}张图] 下载并识别...`);
            if (!taskAllowed(task)) return;
            const dataUrl = await downloadImageAsDataURL(task, pages[p]);
            if (!dataUrl) { log(`❌ 第${p + 1}张图下载失败`); continue; }
            const payload = {
                question: '请识别这张试卷图片中的全部题目（题干、选项），并按题号逐题给出答案。只输出 JSON 数组，格式：[{"num":1,"answer":"A"},{"num":2,"answer":"B,C"},...]。判断题用"正确"或"错误"。不要输出其他任何内容。',
                images: [dataUrl],
                type: 'image',
                platform: 'jdz-exam-image',
                refer: location.href,
            };
            const res = await callAnswer(task, payload, { u: task.account.username || '' });
            if (!taskAllowed(task)) return;
            if (!res.ok) { log(`❌ 第${p + 1}张图识别失败: ${res.msg}`); continue; }
            const answers = parseImagePageAnswers(res.data.answer);
            if (!answers) { log(`⚠️ 第${p + 1}张图返回无法解析: ${String(res.data.answer).slice(0, 120)}`); continue; }
            const nums = Object.keys(answers).map(Number);
            log(`✅ 第${p + 1}张图识别出 ${nums.length} 题答案 (${res.msg})`);
            for (const num of nums) {
                if (!taskAllowed(task)) return;
                const q = byNum[num];
                if (!q) { log(`⚠️ 题${num}未在页面中找到选项，跳过`); continue; }
                const ok = fillExamAnswer(q, answers[num]);
                if (ok) filledCount++;
                log(`${ok ? '✅' : '⚠️'} [${num}题] ${ok ? '已填写' : '未能填写'} 答案=${formatAnswerForLog(answers[num]) || answers[num]}`);
                if (!await waitForTask(task, 800)) return;
            }
            if (!await waitForTask(task, 1500)) return;
        }
        log(`🏁 整页图片答题完成，共填写 ${filledCount} 题`);
        return filledCount > 0;
    }

    async function runExamAutoAnswer(task) {
        if (!taskAllowed(task)) return;
        log('📖 检测到考试页面，开始自动答题');
        // 整页图片型试卷优先处理
        if (extractImagePages().length) {
            await answerImagePages(task);
            if (!taskAllowed(task)) return;
            log('请在原页面检查并手动交卷');
            return;
        }
        // 等待题目渲染
        for (let i = 0; i < 10; i++) {
            const qs = getExamQuestions();
            if (qs.length >= 1) break;
            if (!await waitForTask(task, 1000)) return;
        }
        const questions = getExamQuestions();
        if (!questions.length) {
            log('⚠️ 未解析到题目，可能是整页图片型试卷，跳过');
            return;
        }
        log(`🔍 解析到 ${questions.length} 道题 (${questions[0].mode === 'A' ? '文本结构' : '图片结构'})`);
        for (let i = 0; i < questions.length; i++) {
            if (!taskAllowed(task)) return;
            const q = questions[i];
            const answered = q.isJudge ? q.opts.some(o => o.checked) : q.opts.some(o => o.checked);
            if (answered) continue;
            const res = await answerExamQuestion(task, q);
            if (!taskAllowed(task)) return;
            if (!res.ok) {
                log(`❌ [${q.num}题] 获取失败: ${res.msg}`);
                continue;
            }
            const ok = fillExamAnswer(q, res.answer);
            const ansShow = formatAnswerForLog(res.answer);
            const hit = res.msg && /命中/.test(res.msg) ? ` ${res.msg}` : '';
            log(`${ok ? '✅' : '⚠️'} [${q.num}题] ${ok ? '已填写' : '未能填写'} 答案=${ansShow || '?'}${hit}`);
            if (!await waitForTask(task, 1500)) return;
        }
        log('本轮已结束，请在原页面检查并手动交卷');
    }

    function setupExamWatcher() {
        setInterval(() => {
            if (!store.tasks.exam) return;
            if (isExamPage()) runTaskOnce('exam', runExamAutoAnswer);
        }, 3000);
    }

    /* ======================== 作业/测验自动答题 ======================== */
    function extractWorkQuestions() {
        // 通用提取：页面上可见的题目容器
        const selectors = [
            '[class*="question"]', '[class*="exam"]', '[class*="work"]', '[class*="quiz"]',
            '.set-item', '[class*="stem"]'
        ];
        const seen = new Set();
        const questions = [];
        document.querySelectorAll(selectors.join(',')).forEach(el => {
            if (seen.has(el)) return;
            seen.add(el);
            const text = (el.textContent || '').trim();
            if (text.length < 4) return;
            // 选项
            const opts = [];
            el.querySelectorAll('input[type=radio], input[type=checkbox]').forEach(inp => {
                const label = inp.closest('label');
                const optText = label ? (label.textContent || '').replace(/\s+/g, ' ').trim() : '';
                if (optText) opts.push({ text: optText, el: label || inp, input: inp });
            });
            questions.push({ el, text, opts });
        });
        return questions;
    }

    async function runWorkAutoAnswer(task) {
        if (!taskAllowed(task)) return;
        const questions = extractWorkQuestions();
        if (!questions.length) return;
        log(`📝 检测到作业/测验 ${questions.length} 个题目容器`);
        for (let i = 0; i < questions.length; i++) {
            if (!taskAllowed(task)) return;
            const q = questions[i];
            const opts = q.opts;
            if (!opts.length) continue;
            const already = opts.some(o => o.input && o.input.checked);
            if (already) continue;
            log(`📝 作业第${i + 1}题 调后端...`);
            const payload = { question: q.text.slice(0, 300), options: opts.map(o => o.text), type: 'single' };
            const res = await callAnswer(task, payload, { u: task.account.username || '' });
            if (!taskAllowed(task)) return;
            if (!res.ok) { log(`❌ 作业第${i + 1}题失败: ${res.msg}`); continue; }
            const answer = String(res.data.answer || '').trim();
            const letters = answer.match(/[A-E]/gi) || [];
            let clicked = 0;
            opts.forEach((o, idx) => {
                const letter = String.fromCharCode(65 + idx);
                if (letters.some(l => l.toUpperCase() === letter)) {
                    if (o.input && !o.input.checked) {
                        o.el.click();
                        clicked++;
                    }
                }
            });
            log(`${clicked ? '✅' : '⚠️'} 作业第${i + 1}题 已处理 (${res.msg})`);
            if (!await waitForTask(task, 1500)) return;
        }
    }

    function setupWorkWatcher() {
        setInterval(() => {
            if (!store.tasks.quiz) return;
            if (/work|homework|quiz|test|作业|测验/.test(location.href)) {
                if (!isExamPage()) runTaskOnce('quiz', runWorkAutoAnswer);
            }
        }, 5000);
    }

    /* ======================== 视频检测（含 Shadow DOM） ======================== */
    function findVideosInShadow(root) {
        const results = [];
        try {
            root.querySelectorAll('video').forEach(v => results.push(v));
            root.querySelectorAll('*').forEach(el => {
                if (el.shadowRoot) {
                    el.shadowRoot.querySelectorAll('video').forEach(v => results.push(v));
                    findVideosInShadow(el.shadowRoot).forEach(v => results.push(v));
                }
            });
        } catch (e) { /* ignore */ }
        return results;
    }

    function scanForVideos() {
        if (!store.tasks.video) return;
        const videos = findVideosInShadow(document);
        document.querySelectorAll('iframe').forEach((iframe) => {
            try {
                const iframeVideos = findVideosInShadow(iframe.contentDocument);
                iframeVideos.forEach(v => { if (!videos.includes(v)) videos.push(v); });
            } catch (e) { /* 跨域 */ }
        });
        if (videos.length && !videos.includes(state.currentVideo)) bindVideo(videos[0]);
        if (!videos.length && state.currentVideo) {
            unbindVideo();
            updateUI();
        }
    }

    /* ======================== SPA 路由监听 ======================== */
    let lastUrl = location.href;
    function watchRouteChange() {
        const check = () => {
            if (location.href !== lastUrl) {
                lastUrl = location.href;
                stopTasks();
                unbindVideo();
                scanForVideos();
            }
        };
        window.addEventListener('hashchange', check);
        window.addEventListener('popstate', check);
        const originalPushState = history.pushState;
        const originalReplaceState = history.replaceState;
        history.pushState = function (...args) {
            originalPushState.apply(this, args);
            setTimeout(check, 200);
        };
        history.replaceState = function (...args) {
            originalReplaceState.apply(this, args);
            setTimeout(check, 200);
        };
    }

    function startVideoMonitoring() {
        if (!store.tasks.video || videoObserver) return;
        videoObserver = new MutationObserver((mutations) => {
            if (!store.tasks.video) return;
            if (mutations.some(m => [...m.addedNodes, ...m.removedNodes].some(n =>
                n.nodeType === 1 && (n.tagName === 'VIDEO' || n.tagName === 'IFRAME' || n.querySelector?.('video,iframe'))))) {
                scanForVideos();
            }
        });
        videoObserver.observe(document.documentElement, { childList: true, subtree: true });
        videoScanTimer = setInterval(scanForVideos, CONFIG.retryInterval);
        videoUiTimer = setInterval(() => {
            const video = state.currentVideo;
            if (!store.tasks.video || !video) return;
            if (!video.paused && !video.ended) {
                if (!videoRecord) videoRecord = ensureRecord(video);
                videoRecord.watched += 1;
                videoRecord.lastSeen = Date.now();
                saveRecords();
            }
            updateUI();
        }, 1000);
        scanForVideos();
    }

    function stopVideoMonitoring() {
        if (videoObserver) videoObserver.disconnect();
        videoObserver = null;
        clearInterval(videoScanTimer);
        clearInterval(videoUiTimer);
        videoScanTimer = videoUiTimer = null;
        unbindVideo();
        updateUI();
    }

    /* ======================== 原生视频静音 ======================== */
    const playbackMuteOwners = new Map();
    let playbackMuteHandled = new WeakSet();
    let playbackMuteObserver = null;
    let playbackMuteActive = false;

    function supportsPlaybackMute() {
        return window.top === window;
    }

    function releasePlaybackMute(video, restore) {
        const owner = playbackMuteOwners.get(video);
        if (!owner) return;
        playbackMuteOwners.delete(video);
        video.removeEventListener('volumechange', owner.onVolumeChange);
        if (!restore) return;
        // 只还原本脚本设置的 muted，不重置用户的音量或播放状态。
        playbackMuteHandled.delete(video);
        if (video.muted) video.muted = false;
    }

    function mutePlayingVideo(video) {
        if (!playbackMuteActive || !store.mutePlayback || video?.tagName !== 'VIDEO' ||
            video.ownerDocument !== document || !video.isConnected || video.paused || video.ended ||
            playbackMuteHandled.has(video) || !video.getClientRects().length) return;
        const visibility = getComputedStyle(video).visibility;
        if (visibility === 'hidden' || visibility === 'collapse') return;
        playbackMuteHandled.add(video);
        if (video.muted) return; // 本来就静音，不取得所有权。
        const owner = { expectedMuteEvent: true, volume: video.volume };
        owner.onVolumeChange = () => {
            if (playbackMuteOwners.get(video) !== owner) return;
            if (!video.muted) {
                // 用户或播放器已经取消静音，不再强制恢复。
                releasePlaybackMute(video, false);
            } else if (video.volume !== owner.volume) {
                // 用户调整音量不影响对 muted 的记录，也不回写音量。
                owner.volume = video.volume;
            } else if (owner.expectedMuteEvent) {
                owner.expectedMuteEvent = false;
            } else {
                // 有额外的静音状态事件，不能假定仍拥有当前状态。
                releasePlaybackMute(video, false);
            }
        };
        playbackMuteOwners.set(video, owner);
        video.addEventListener('volumechange', owner.onVolumeChange);
        try { video.muted = true; }
        catch (e) { releasePlaybackMute(video, false); }
    }

    function onNativeVideoPlay(event) {
        mutePlayingVideo(event.target);
    }

    function startPlaybackMute() {
        if (!store.mutePlayback || playbackMuteActive || !supportsPlaybackMute()) return;
        playbackMuteActive = true;
        document.addEventListener('play', onNativeVideoPlay, true);
        playbackMuteObserver = new MutationObserver((mutations) => {
            if (!playbackMuteActive || !store.mutePlayback) return;
            for (const mutation of mutations) {
                if (mutation.removedNodes.length) {
                    for (const video of playbackMuteOwners.keys()) {
                        if (!video.isConnected || video.ownerDocument !== document) releasePlaybackMute(video, true);
                    }
                }
                for (const node of mutation.addedNodes) {
                    if (node.nodeType !== 1) continue;
                    if (node.tagName === 'VIDEO') mutePlayingVideo(node);
                    else node.querySelectorAll?.('video').forEach(mutePlayingVideo);
                }
            }
        });
        playbackMuteObserver.observe(document.documentElement, { childList: true, subtree: true });
        document.querySelectorAll('video').forEach(mutePlayingVideo);
    }

    function stopPlaybackMute() {
        if (!playbackMuteActive) return;
        playbackMuteActive = false;
        document.removeEventListener('play', onNativeVideoPlay, true);
        playbackMuteObserver.disconnect();
        playbackMuteObserver = null;
        for (const video of playbackMuteOwners.keys()) releasePlaybackMute(video, true);
    }

    function onPlaybackMuteChange(event) {
        if (!supportsPlaybackMute()) return;
        const enabled = event.currentTarget.checked === true;
        if (store.mutePlayback === enabled) return;
        store.mutePlayback = enabled;
        playbackMuteHandled = new WeakSet();
        saveStore();
        if (enabled) startPlaybackMute();
        else stopPlaybackMute();
    }

    /* ======================== UI ======================== */
    let panelEl = null;
    let statusEl = null;
    let homeTitleEl = null;
    let logListEl = null;
    let recordListEl = null;
    let activePage = 'home';
    let loginStatusEl = null;

    function switchPage(name) {
        activePage = name;
        document.querySelectorAll('.olvh-tab').forEach(t => t.classList.toggle('active', t.dataset.page === name));
        document.querySelectorAll('.olvh-page').forEach(p => p.classList.toggle('active', p.id === 'olvh-page-' + name));
    }

    function renderLogPanel() {
        if (!logListEl) return;
        if (!logStore.list.length) {
            logListEl.innerHTML = '<div class="olvh-empty">暂无日志</div>';
            return;
        }
        const html = logStore.list.slice().reverse().map(item => {
            const t = item.time;
            const ts = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
            return `<div class="olvh-log-item"><span class="t">${ts}</span>${safeText(item.msg)}</div>`;
        }).join('');
        logListEl.innerHTML = html;
        logListEl.scrollTop = 0;
    }

    function renderRecordPanel() {
        if (!recordListEl) return;
        if (!records.length) {
            recordListEl.innerHTML = '<div class="olvh-empty">暂无学习记录</div>';
            return;
        }
        const html = records.map(r => {
            const badge = r.done
                ? '<span class="rd done">已完成</span>'
                : '<span class="rd ing">学习中</span>';
            return `<div class="olvh-record-item">
                <div class="rt">${safeText(r.title)}</div>
                <div class="rs">${badge} · 已学 ${formatDuration(r.watched)} · ${formatTime(r.lastSeen)}</div>
            </div>`;
        }).join('');
        recordListEl.innerHTML = html;
    }

    function updateLoginStatus() {
        if (!loginStatusEl) return;
        if (store.account.scriptKey) {
            loginStatusEl.innerHTML = `✅ 已登录：<b>${safeText(store.account.username || '')}</b>${formatQuotaText()}`;
        } else if (store.account.token) {
            loginStatusEl.innerHTML = `✅ 已登录（未同步密钥）：<b>${safeText(store.account.username || '')}</b>`;
        } else {
            loginStatusEl.innerHTML = '❌ 未登录，请填写账号密码';
        }
    }

    function createPanel() {
        if (window.top !== window.self) return;
        if (document.getElementById('olvh-panel')) return;
        if (!document.body) {
            document.addEventListener('DOMContentLoaded', createPanel);
            return;
        }

        panelEl = document.createElement('div');
        panelEl.id = 'olvh-panel';
        panelEl.innerHTML = `
            <style>
                #olvh-panel {
                    position: fixed; top: 80px; right: 20px; z-index: 999999;
                    font-family: -apple-system, "Microsoft YaHei", sans-serif; font-size: 13px;
                    width: 280px;
                }
                #olvh-header {
                    background: linear-gradient(135deg, #4CAF50, #2E7D32); color: #fff;
                    padding: 8px 12px; border-radius: 8px 8px 0 0; cursor: move;
                    display: flex; align-items: center; justify-content: space-between;
                    font-weight: 600; user-select: none; box-shadow: 0 2px 8px rgba(0,0,0,0.2);
                }
                #olvh-header .title { font-size: 13px; }
                #olvh-toggle {
                    background: rgba(255,255,255,0.2); border: none; color: #fff;
                    width: 22px; height: 22px; border-radius: 50%; cursor: pointer;
                    font-size: 14px; line-height: 1; display: flex; align-items: center; justify-content: center;
                }
                #olvh-toggle:hover { background: rgba(255,255,255,0.35); }
                #olvh-body {
                    background: #fff; border: 1px solid #e0e0e0; border-top: none;
                    border-radius: 0 0 8px 8px; box-shadow: 0 4px 16px rgba(0,0,0,0.15);
                }
                #olvh-body.collapsed { display: none; }
                .olvh-tabs { display: flex; background: #f5f5f5; border-bottom: 1px solid #e0e0e0; }
                .olvh-tab {
                    flex: 1; text-align: center; padding: 8px 0; cursor: pointer;
                    color: #666; font-size: 12px; border-bottom: 2px solid transparent; transition: all 0.15s;
                }
                .olvh-tab:hover { background: #e8f5e9; color: #2E7D32; }
                .olvh-tab.active { color: #4CAF50; font-weight: 700; border-bottom-color: #4CAF50; background: #fff; }
                .olvh-page { display: none; padding: 10px; max-height: 380px; overflow-y: auto; }
                .olvh-page.active { display: block; }
                .olvh-section { margin-bottom: 10px; }
                .olvh-section:last-child { margin-bottom: 0; }
                .olvh-label { color: #666; font-size: 11px; margin-bottom: 5px; display: flex; justify-content: space-between; align-items: center; }
                    padding: 5px 0; border: 1px solid #ddd; background: #f9f9f9; border-radius: 4px;
                    cursor: pointer; text-align: center; font-size: 12px; color: #333; transition: all 0.15s;
                }
                .olvh-toggle-row { display: flex; justify-content: space-between; align-items: center; padding: 4px 0; }
                .olvh-toggle-row span { color: #555; }
                .olvh-switch { position: relative; width: 36px; height: 20px; background: #ccc; border-radius: 10px; cursor: pointer; transition: background 0.2s; }
                .olvh-switch.on { background: #4CAF50; }
                .olvh-switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; background: #fff; border-radius: 50%; transition: left 0.2s; }
                .olvh-switch.on::after { left: 18px; }
                .olvh-status { font-size: 11px; color: #999; margin-top: 8px; padding-top: 8px; border-top: 1px solid #eee; }
                .olvh-status .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; vertical-align: middle; }
                .olvh-status .dot.green { background: #4CAF50; }
                .olvh-status .dot.gray { background: #ccc; }
                .olvh-status .dot.red { background: #f44336; }
                    width: 100%; padding: 6px; margin-top: 6px; background: #ff9800; color: #fff;
                    border: none; border-radius: 4px; cursor: pointer; font-size: 12px; font-weight: 600;
                }
                .olvh-log-list { font-family: Consolas, Monaco, monospace; font-size: 11px; line-height: 1.6; color: #444; }
                .olvh-log-item { padding: 2px 0; border-bottom: 1px dashed #f0f0f0; word-break: break-all; }
                .olvh-log-item .t { color: #aaa; margin-right: 4px; }
                .olvh-record-item { padding: 6px 0; border-bottom: 1px dashed #f0f0f0; }
                .olvh-record-item .rt { font-size: 11px; color: #333; word-break: break-all; margin-bottom: 2px; }
                .olvh-record-item .rs { font-size: 11px; color: #999; }
                .olvh-record-item .rd { display: inline-block; font-size: 10px; padding: 1px 6px; border-radius: 8px; color: #fff; }
                .olvh-record-item .rd.done { background: #4CAF50; }
                .olvh-record-item .rd.ing { background: #ff9800; }
                .olvh-hint { font-size: 11px; color: #999; margin-top: 6px; line-height: 1.5; }
                .olvh-empty { color: #bbb; font-size: 11px; text-align: center; padding: 12px 0; }
                .olvh-title-row { font-size: 11px; color: #333; word-break: break-all; margin-bottom: 6px; }
                .olvh-clear-btn { width: 100%; padding: 4px; margin-top: 6px; background: #eee; color: #666; border: 1px solid #ddd; border-radius: 4px; cursor: pointer; font-size: 11px; }
                .olvh-clear-btn:hover { background: #e0e0e0; }
                .olvh-login-box { border: 1px solid #e0e0e0; border-radius: 6px; padding: 8px; background: #fafafa; }
                .olvh-login-row { display: flex; gap: 4px; margin-bottom: 6px; }
                .olvh-login-row input { flex: 1; padding: 5px 8px; border: 1px solid #ddd; border-radius: 4px; font-size: 12px; outline: none; min-width: 0; }
                .olvh-login-row input:focus { border-color: #4CAF50; }
                .olvh-login-btn { width: 100%; padding: 6px; background: #4CAF50; color: #fff; border: none; border-radius: 4px; cursor: pointer; font-size: 12px; font-weight: 600; }
                .olvh-login-btn:hover { background: #388E3C; }
                .olvh-login-btn:disabled { background: #a5d6a7; cursor: not-allowed; }
                .olvh-login-status { font-size: 11px; margin-top: 6px; color: #999; word-break: break-all; }
                .olvh-logout-btn { width: 100%; padding: 4px; margin-top: 6px; background: #eee; color: #d32f2f; border: 1px solid #ddd; border-radius: 4px; cursor: pointer; font-size: 11px; }
                .olvh-logout-btn:hover { background: #f5e3e3; }
                .olvh-login-actions { display: flex; gap: 4px; margin-top: 6px; }
                .olvh-login-actions button { flex: 1; padding: 4px; border: 1px solid #ddd; border-radius: 4px; cursor: pointer; font-size: 11px; }
                .olvh-usercenter-btn { background: #e3f2fd; color: #1565c0; }
                .olvh-usercenter-btn:hover { background: #bbdefb; }
                .olvh-task-switch { border: 1px solid #e0e0e0; border-radius: 6px; padding: 8px; background: #fafafa; }
                .olvh-task-desc { font-size: 10px; color: #999; margin-top: 4px; }
            </style>
            <div id="olvh-header">
                <span class="title">🎨 景德镇艺术-学习助手</span>
                <button id="olvh-toggle">−</button>
            </div>
            <div id="olvh-body">
                <div class="olvh-tabs">
                    <div class="olvh-tab active" data-page="home">首页</div>
                    <div class="olvh-tab" data-page="quiz">答题</div>
                    <div class="olvh-tab" data-page="log">日志</div>
                    <div class="olvh-tab" data-page="record">记录</div>
                    <div class="olvh-tab" data-page="settings">设置</div>
                </div>
                <div class="olvh-page active" id="olvh-page-home">
                    <div class="olvh-section">
                        <div class="olvh-title-row">🔑 账号登录</div>
                        <div class="olvh-login-box">
                            <div class="olvh-login-row">
                                <input type="text" id="olvh-login-user" placeholder="用户名/邮箱">
                                <input type="password" id="olvh-login-pwd" placeholder="密码">
                            </div>
                            <button class="olvh-login-btn" id="olvh-login-btn">登录并同步密钥</button>
                            <div class="olvh-login-actions">
                                <button class="olvh-usercenter-btn" id="olvh-usercenter-btn">👤 用户中心</button>
                                <button class="olvh-logout-btn" id="olvh-logout-btn" style="${store.account.scriptKey ? '' : 'display:none'}">退出登录</button>
                            </div>
                            <div class="olvh-login-status" id="olvh-login-status">${store.account.scriptKey ? '已登录' : '未登录'}</div>
                        </div>
                        <div class="olvh-hint">登录后自动获取脚本密钥，用于云端AI答题。也支持用户名或邮箱登录。</div>
                    </div>
                    <div class="olvh-section">
                        <div class="olvh-title-row" id="olvh-home-title">尚未检测到视频</div>
                        <div class="olvh-status" id="olvh-status">
                            <span class="dot gray" id="olvh-status-dot"></span>
                            <span id="olvh-status-text">等待检测视频...</span>
                        </div>
                    </div>
                </div>
                <div class="olvh-page" id="olvh-page-quiz">
                    <div class="olvh-section">
                        <div class="olvh-title-row">📋 自动任务</div>
                        <div class="olvh-task-switch">
                            <div class="olvh-toggle-row">
                                <span>📖 考试自动答题</span>
                                <div class="olvh-switch ${store.tasks.exam ? 'on' : ''}" id="olvh-task-exam"></div>
                            </div>
                            <div class="olvh-task-desc">进入考试页自动识别题目并填写答案</div>
                            <div class="olvh-toggle-row">
                                <span>📝 作业/测验自动答题</span>
                                <div class="olvh-switch ${store.tasks.quiz ? 'on' : ''}" id="olvh-task-quiz"></div>
                            </div>
                            <div class="olvh-task-desc">进入作业/测验页自动填写答案</div>
                            <div class="olvh-toggle-row">
                                <span>🎬 视频状态与本地记录</span>
                                <div class="olvh-switch ${store.tasks.video ? 'on' : ''}" id="olvh-task-video"></div>
                            </div>
                            <div class="olvh-task-desc">只读取原播放器的状态，不更改播放、音量或进度</div>
                        </div>
                        <div class="olvh-hint">勾选的任务才会执行，未勾选则跳过。</div>
                    </div>
                </div>
                <div class="olvh-page" id="olvh-page-log">
                    <div class="olvh-section">
                        <div class="olvh-log-list" id="olvh-log-list"><div class="olvh-empty">暂无日志</div></div>
                        <button class="olvh-clear-btn" id="olvh-log-clear">清空日志</button>
                    </div>
                </div>
                <div class="olvh-page" id="olvh-page-record">
                    <div class="olvh-section">
                        <div id="olvh-record-list"><div class="olvh-empty">暂无学习记录</div></div>
                        <button class="olvh-clear-btn" id="olvh-record-clear">清空记录</button>
                    </div>
                </div>
                <div class="olvh-page" id="olvh-page-settings">
                    <div class="olvh-section">
                        <div class="olvh-title-row">视频与学习</div>
                        <label class="olvh-toggle-row" for="olvh-mute-playback">
                            <span>静音播放</span>
                            <input type="checkbox" id="olvh-mute-playback" aria-describedby="olvh-mute-playback-help" ${store.mutePlayback ? 'checked' : ''} ${supportsPlaybackMute() ? '' : 'disabled'}>
                        </label>
                        <div class="olvh-task-desc" id="olvh-mute-playback-help">只在你播放时静音，不会自动播放或切章；仅支持当前页面可访问的原生视频，不操作内嵌播放器。</div>
                        <div class="olvh-hint">播放、音量与倍速请使用页面原播放器。</div>
                    </div>
                    <div class="olvh-section">
                        <div class="olvh-title-row">自动提交 / 自动交卷</div>
                        <div class="olvh-hint">已停用，请在原页面核对答案后手动提交或交卷。</div>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(panelEl);

        statusEl = document.getElementById('olvh-status-text');
        homeTitleEl = document.getElementById('olvh-home-title');
        logListEl = document.getElementById('olvh-log-list');
        recordListEl = document.getElementById('olvh-record-list');
        loginStatusEl = document.getElementById('olvh-login-status');

        bindUIEvents();
        makeDraggable();
        renderLogPanel();
        renderRecordPanel();
        updateLoginStatus();
    }

    function bindUIEvents() {
        const toggleBtn = document.getElementById('olvh-toggle');
        const body = document.getElementById('olvh-body');
        toggleBtn.addEventListener('click', () => {
            body.classList.toggle('collapsed');
            toggleBtn.textContent = body.classList.contains('collapsed') ? '+' : '−';
        });

        document.querySelectorAll('.olvh-tab').forEach(tab => {
            tab.addEventListener('click', () => switchPage(tab.dataset.page));
        });

        // 登录
        const loginBtn = document.getElementById('olvh-login-btn');
        const userInput = document.getElementById('olvh-login-user');
        const pwdInput = document.getElementById('olvh-login-pwd');
        const doLogin = async () => {
            const u = userInput.value.trim();
            const p = pwdInput.value;
            if (!u || !p) { loginStatusEl.textContent = '请填写用户名和密码'; return; }
            loginBtn.disabled = true;
            loginBtn.textContent = '登录中...';
            const res = await backendLogin(u, p);
            loginStatusEl.textContent = res.msg;
            if (res.ok) {
                userInput.value = '';
                pwdInput.value = '';
                document.getElementById('olvh-logout-btn').style.display = '';
                updateLoginStatus();
                log('🔑', res.msg);
                refreshAccountBadge();
            }
            loginBtn.disabled = false;
            loginBtn.textContent = '登录并同步密钥';
        };
        loginBtn.addEventListener('click', doLogin);
        pwdInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
        document.getElementById('olvh-usercenter-btn').addEventListener('click', () => {
            window.open(CONFIG.backendBase + '/user', '_blank');
        });
        document.getElementById('olvh-logout-btn').addEventListener('click', () => {
            stopTasks();
            store.account = { username: '', token: '', scriptKey: '' };
            saveStore();
            document.getElementById('olvh-logout-btn').style.display = 'none';
            updateLoginStatus();
            log('👋 已退出登录');
        });

        // 任务开关
        const bindSwitch = (id, key, logText) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.addEventListener('click', () => {
                store.tasks[key] = !store.tasks[key];
                if (key === 'video') {
                    if (store.tasks.video) startVideoMonitoring();
                    else stopVideoMonitoring();
                } else if (!store.tasks[key]) {
                    stopTask(key);
                }
                el.classList.toggle('on', store.tasks[key]);
                saveStore();
                log(logText, store.tasks[key] ? '开启' : '关闭');
            });
        };
        bindSwitch('olvh-task-exam', 'exam', '考试自动答题');
        bindSwitch('olvh-task-quiz', 'quiz', '作业/测验自动答题');
        bindSwitch('olvh-task-video', 'video', '视频状态与本地记录');
        document.getElementById('olvh-mute-playback').addEventListener('change', onPlaybackMuteChange);

        document.getElementById('olvh-log-clear').addEventListener('click', () => {
            logStore.list = [];
            renderLogPanel();
            log('日志已清空');
        });

        document.getElementById('olvh-record-clear').addEventListener('click', () => {
            records = [];
            saveRecords();
            renderRecordPanel();
            log('学习记录已清空');
        });

    }

    function updateUI() {
        if (!panelEl) return;
        if (statusEl) {
            const dot = document.getElementById('olvh-status-dot');
            if (state.currentVideo) {
                const playing = !state.currentVideo.paused;
                const rate = state.currentVideo.playbackRate;
                statusEl.textContent = playing
                    ? `播放中 · ${rate}x · ${Math.round(state.currentVideo.currentTime)}s`
                    : `已检测 · 暂停中 · ${rate}x`;
                if (dot) dot.className = 'dot ' + (playing ? 'green' : 'red');
            } else {
                statusEl.textContent = store.tasks.video ? '等待检测视频...' : '视频状态与记录已关闭';
                if (dot) dot.className = 'dot gray';
            }
        }
        if (homeTitleEl) {
            if (state.currentVideo) {
                homeTitleEl.textContent = `📺 ${document.title || '当前视频'}`;
            } else {
                homeTitleEl.textContent = '尚未检测到视频';
            }
        }
    }

    function makeDraggable() {
        const header = document.getElementById('olvh-header');
        const panel = document.getElementById('olvh-panel');
        let isDragging = false, startX, startY, startLeft, startTop;
        header.addEventListener('mousedown', (e) => {
            if (e.target.id === 'olvh-toggle') return;
            isDragging = true;
            startX = e.clientX; startY = e.clientY;
            const rect = panel.getBoundingClientRect();
            startLeft = rect.left; startTop = rect.top;
            panel.style.right = 'auto';
            panel.style.left = startLeft + 'px';
            panel.style.top = startTop + 'px';
            e.preventDefault();
        });
        document.addEventListener('mousemove', (e) => {
            if (!isDragging) return;
            panel.style.left = (startLeft + e.clientX - startX) + 'px';
            panel.style.top = (startTop + e.clientY - startY) + 'px';
        });
        document.addEventListener('mouseup', () => { isDragging = false; });
    }

    /* ======================== 启动 ======================== */
    function init() {
        loadStore();
        loadRecords();
        log('景德镇艺术-学习助手 v4.1.0 启动');

        const start = () => {
            createPanel();
            watchRouteChange();
            setupExamWatcher();
            setupWorkWatcher();
            startVideoMonitoring();
            startPlaybackMute();
            window.addEventListener('pagehide', () => {
                taskPageActive = false;
                stopTasks();
                stopVideoMonitoring();
                stopPlaybackMute();
            });
            window.addEventListener('pageshow', () => { taskPageActive = true; });
            window.addEventListener('pageshow', startVideoMonitoring);
            window.addEventListener('pageshow', startPlaybackMute);

            if (isExamPage()) {
                log('📖 检测到考试页面');
                runTaskOnce('exam', runExamAutoAnswer);
            }

        };

        if (document.body) start();
        else document.addEventListener('DOMContentLoaded', start);
    }

    init();
})();
