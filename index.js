/*
 * Luciole 2.0 —— 小萤火 · 帷幕沙漏（均匀散落内核）
 * clean-room 重构 · Phase 1
 *
 * 产品宪法（不可违背）：
 *  1. 真相锁定，路径开放。
 *  2. 玩家输入是行动意图，不是既成事实。
 *  3. 上帝掌握真相，不掌握选择。
 *  4. 演员只有当下的演出权——完整秘密永不进入演员上下文。
 *  5. 受保护范围之外，故事仍能正常呼吸。
 *
 * 安全承诺（全部本地可验证）：
 *  - 结构安全：hidden_secret 只进编译请求，永不进注入文本；
 *  - 白名单安全：注入文本只来自已编译并通过安检的候选；
 *  - 字面安检：禁词表 + 残留酒馆宏拦截 + 秘密原文连续片段重合检查。
 *
 * 明确不做（Phase 1）：
 *  - 无 pending 锁、无探针、无两阶段事务、无 inverse diff、无版本迁移；
 *  - 无三层洋葱、无六档阶段；
 *  - 运行期 API 调用数 = 0（编译期才联网）。
 */
(function () {
    'use strict';

    /* ================================================================
     * 1. 常量与小工具
     * ================================================================ */

    /* 面板上显示的版本号。改版本时这里和 manifest.json 一起改——
     * 界面上看得见版本，才能一眼确认新文件到底装上没有。 */
    var VERSION = '3.21.0';

    var EXT_NAME = 'luciole_v2';
    var INJECT_KEY = 'luciole_v2_clue';
    /* 三条注入通道，各管各的，绝不合并——
     * 合并的话：正挂着幕本时按一下须知，就会把幕本冲掉。 */
    var INJECT_KEY_ACT = 'luciole_v2_act';     // 第二幕 · 幕本（常驻）
    var INJECT_KEY_BRIEF = 'luciole_v2_brief'; // 随身须知（一次性，手动）
    var INJECT_KEY_MIST = 'luciole_v2_mist';   // 萤火之罩 · 此刻所在（环境卡，常驻）。键名是迷雾森林时代的，不改
    var INJECT_KEY_DOME = 'luciole_v2_dome';   // 萤火之罩 · 这一手（线索 / 变故 / 灾难，贴耳，占一个回复位）
    var INJECT_KEY_STEP = 'luciole_v2_step';   // 第二幕 · 剧情步骤（贴耳，一轮一步）
    var INJECT_KEY_RAIN = 'luciole_v2_rain';   // 第三幕 · 剧情雨（贴耳，一场占一个回复位）
    var INJECT_KEY_BUMP = 'luciole_v2_bump';   // 第三幕 · 崎岖（贴耳，一道坎占一个回复位）
    var WISH_OVERLAP_WINDOW = 6;               // 愿望原文指纹窗口（铁律1的机器实现）
    var PANEL_ID = 'lcl2_panel';
    var LOG_LIMIT = 120;
    var SECRET_OVERLAP_WINDOW = 12;   // 秘密原文连续重合检查窗口（字符）
    var DEFAULT_BATCH = 8;            // 编译分批：每批线索条数上限

    var rehearsal = null;    // 仅在一次同步排演期间引向副本，finally 中立即归还
    function ctx() { return rehearsal || SillyTavern.getContext(); }

    /* 聊天身份令牌：用于跨异步边界确认"还是刚才那个聊天"。
     * 依次尝试三种来源，全都拿不到就返回空串——空串 = 守卫自动失效，
     * 行为与打补丁前完全一致，绝不会因为取不到 id 就误杀编译。 */
    var chatTokenSource = '';
    function chatToken() {
        var c;
        try { c = ctx(); } catch (e) { return ''; }
        try {
            if (typeof c.getCurrentChatId === 'function') {
                var v = c.getCurrentChatId();
                if (v !== null && v !== undefined && v !== '') { chatTokenSource = 'getCurrentChatId'; return String(v); }
            }
        } catch (e) { }
        try {
            if (c.chatId !== null && c.chatId !== undefined && c.chatId !== '') { chatTokenSource = 'chatId'; return String(c.chatId); }
        } catch (e) { }
        try {
            var ch = (c.characterId === null || c.characterId === undefined) ? '' : c.characterId;
            var gr = (c.groupId === null || c.groupId === undefined) ? '' : c.groupId;
            if (ch !== '' || gr !== '') { chatTokenSource = 'character/group'; return 'ch:' + ch + '|gr:' + gr; }
        } catch (e) { }
        chatTokenSource = '';
        return '';
    }

    /* 守卫判据：只有"两头都拿得到令牌、且不一样"才算换了聊天。
     * 任何一头是空串都放行——宁可守卫失灵，不可误杀。 */
    function chatChangedSince(token) {
        if (!token) return false;
        var now = chatToken();
        if (!now) return false;
        return now !== token;
    }

    /* 把模型回话截成一行放进日志——查问题时「它到底说了什么」比什么都重要 */
    function peek(raw, n) {
        var t = String(raw == null ? '' : raw).replace(/\s+/g, ' ');
        t = t.replace(/^\s+|\s+$/g, '');
        if (!t) return '（空回复）';
        n = n || 80;
        return t.length > n ? (t.slice(0, n) + '…') : t;
    }

    function trim(v) { return String(v == null ? '' : v).replace(/^\s+|\s+$/g, ''); }
    function isArray(v) { return Object.prototype.toString.call(v) === '[object Array]'; }
    function isObject(v) { return !!v && typeof v === 'object' && !isArray(v); }
    function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }
    function clone(v) { try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; } }
    function nowIso() { return new Date().toISOString(); }

    function uid(prefix) {
        return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    }

    function esc(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function toast(msg, kind) {
        if (rehearsal) return;
        try {
            var t = window.toastr;
            if (!t) return;
            if (kind === 'error') t.error(msg, '小萤火');
            else if (kind === 'warning') t.warning(msg, '小萤火');
            else if (kind === 'success') t.success(msg, '小萤火');
            else t.info(msg, '小萤火');
        } catch (e) { }
    }

    /* 残留酒馆宏检测：注入文本里绝不允许出现 {{...}}，
     * 防止酒馆在插件安检之后二次展开内容（交接书 实机坑 #8）。 */
    function hasResidualMacro(text) {
        return /\{\{[^}]*\}\}/.test(String(text || ''));
    }

    /* 与秘密原文的连续片段重合检查：
     * 对秘密文本做长度 SECRET_OVERLAP_WINDOW 的滑动窗口，
     * 任一窗口若原样出现在线索里则判定泄漏。纯本地、可严格证明。 */
    function windowOverlap(textA, textB, win) {
        var a = String(textA || '').replace(/\s+/g, '');
        var b = String(textB || '').replace(/\s+/g, '');
        if (b.length < win) return false;
        for (var i = 0; i + win <= b.length; i++) {
            if (a.indexOf(b.substr(i, win)) >= 0) return true;
        }
        return false;
    }

    // 长底牌沿用各通道的连续字数。短底牌按全文匹配，保护词独立生效。
    // 只返回原因，避免日志、错误弹窗把短底牌整句复述出来。
    function guardedFragment(text, secret, width, words) {
        if (!text || (!secret && !(words && words.length))) return null;
        var body = String(text).replace(/\s+/g, '');
        if (!body) return null;
        for (var i = 0; words && i < words.length; i++) {
            var word = String(words[i] || '').replace(/\s+/g, '');
            if (word && body.indexOf(word) >= 0) return '命中真相保护词';
        }
        var truth = String(secret || '').replace(/\s+/g, '');
        if (!truth) return null;
        if (truth.length <= width) return body.indexOf(truth) >= 0 ? '完整底牌' : null;
        var a = body.length <= truth.length ? body : truth;
        var b = body.length <= truth.length ? truth : body;
        for (i = 0; i + width <= a.length; i++) {
            if (b.indexOf(a.substr(i, width)) >= 0) return '连续重合 ' + width + ' 字';
        }
        return null;
    }

    function overlapsSecret(clueText, secretText, words) {
        return !!guardedFragment(clueText, secretText, SECRET_OVERLAP_WINDOW, words);
    }

    function containsBanned(clueText, bannedList) {
        var text = String(clueText || '');
        for (var i = 0; i < (bannedList || []).length; i++) {
            var w = trim(bannedList[i]);
            if (w && text.indexOf(w) >= 0) return w;
        }
        return null;
    }

    /* ================================================================
     * 2. 存储层
     *  - 全局设置（extensionSettings）：连接配置、注入深度等跨聊天偏好
     *  - 故事账本（chatMetadata）：每个聊天独立，绝不串线
     * ================================================================ */

    function defaultSettings() {
        return {
            /* 总电闸。true = 小萤火干活；false = 三条通道全停，进度原地冻住。
             * 默认 true——老账本升级上来必须行为不变，绝不能装完新版发现故事哑了。 */
            enabled: true,
            api: { url: '', key: '', model: '', timeout_s: 240, max_tokens: 4000, temperature: 0.8 },
            use_tavern: false,     // true = 用酒馆当前连接（raw/quiet 降级，非流式，可能超时）
            depth: 1,              // setExtensionPrompt 注入深度
            batch_size: DEFAULT_BATCH,
            show_floater: true,    // 萤火虫浮标（可停进避风塘）
            theme: 'night',        // night = 夜·墨夜 / day = 昼·原稿纸
            page: 'veil',          // 当前停在哪一页：veil 帷幕沙漏 | act 星星点灯 | mist 迷雾山雨（雨与坎）| dome 萤火之罩
            api2: { url: '', key: '', model: '' },   // 帷幕沙漏 · 调度员 / God（留空复用本页编译连接）
            /* 三幕各自的连接，互不干涉：一页配好一页就能独立走。
             * 页内允许「留空复用本页主连接」，跨页不复用。 */
            act_api: { url: '', key: '', model: '', timeout_s: 240, max_tokens: 4000, temperature: 0.8, use_tavern: false },   // 星星点灯 · 切星
            api3: { url: '', key: '', model: '' },   // 星星点灯 · 领航员（留空复用本页切星连接）
            mist_api: { url: '', key: '', model: '' },   // 迷雾山雨 · God（剧情雨 / 崎岖）。键名是迷雾森林时代的，不改
            dome_api: { url: '', key: '', model: '' },   // 萤火之罩 · God（v3.17 分页时从 mist_api 抄一份过来，之后各改各的）
            /* 剧情雨 · God 怎么读「故事到现在」（v3.13）：
             * 未隐藏的楼层里若有这些标签块，就只读块内的摘要；没有的楼读正文。 */
            rain_sum_tags: '摘要, summary, 小结, 总结',
            rain_full_n: 4,        // 最近几层不读摘要、读全文——God 得知道此刻的现场
            /* 自拟预设仓（v3.14）：内置的八个口味签不对胃口，就自己拟——修仙、甜甜恋爱……
             * 仓是全局的（换聊天还在）；勾不勾是每个聊天自己的事，记在 rain_book.tones 里。 */
            rain_presets: [],      // { id, name, text }：text 是写给 God 的「这种雨是什么样的」，永不注入
            rain_no_builtin: false,   // 收起内置的八个，只用自己拟的
            ctx_strip: 'thinking, think, cot, reasoning, thought, plan, 思考, 思维链',  // 读上下文时剔除的标签块
            ctx_prefer: '',         // 若填写：楼层中含任一此类标签块时，只取块内文本（如 正文, summary）
            // 提示词预设：全局共用。'builtin' 是保留名，永远等于代码默认值，改不动也删不掉——
            // 随时有个干净的参照可比对。用户改的都是副本。
            prompt_presets: { active: 'builtin', list: [] },
            /* 界面偏好（v3.11）：哪些分格开着、哪些说明收起了、面板是否靠边停。
             * 只管面板长什么样，不参与任何一幕的运行。 */
            ui: { open: {}, nohelp: {}, dock: false },
            /* 开局默认（v3.19）：玩家存下的一套旋钮（间隔、模式、口味签……不含任何内容）。
             * 新聊天的账本第一次被创建时套上去。null = 没存过，用出厂配置。 */
            defaults: null
        };
    }

    function settings() {
        var c = ctx();
        var root = c.extensionSettings || (c.extensionSettings = {});
        if (!isObject(root[EXT_NAME])) root[EXT_NAME] = defaultSettings();
        var s = root[EXT_NAME];
        var d = defaultSettings();
        if (!isObject(s.api)) s.api = d.api;
        if (!isObject(s.api2)) s.api2 = d.api2;
        if (!isObject(s.api3)) s.api3 = d.api3;
        var k;
        for (k in d.api) if (s.api[k] === undefined) s.api[k] = d.api[k];
        for (k in d.api2) if (s.api2[k] === undefined) s.api2[k] = d.api2[k];
        for (k in d.api3) if (s.api3[k] === undefined) s.api3[k] = d.api3[k];
        /* 一次性搬家（v3.8.1）：以前切星借编译连接、雾林 God 借调度员连接。
         * 分家时把当时实际生效的那份抄过去，装完新版三页都照旧能跑，一个都不哑。 */
        if (!isObject(s.act_api)) {
            s.act_api = d.act_api;
            s.act_api.url = s.api.url; s.act_api.key = s.api.key; s.act_api.model = s.api.model;
            s.act_api.timeout_s = s.api.timeout_s; s.act_api.max_tokens = s.api.max_tokens; s.act_api.temperature = s.api.temperature;
            s.act_api.use_tavern = !!s.use_tavern;
        }
        for (k in d.act_api) if (s.act_api[k] === undefined) s.act_api[k] = d.act_api[k];
        if (!isObject(s.mist_api)) {
            s.mist_api = d.mist_api;
            s.mist_api.url = trim(s.api2.url) || s.api.url;
            s.mist_api.key = trim(s.api2.key) || s.api.key;
            s.mist_api.model = trim(s.api2.model) || s.api.model;
        }
        for (k in d.mist_api) if (s.mist_api[k] === undefined) s.mist_api[k] = d.mist_api[k];
        /* 一次性搬家（v3.17）：萤火之罩从迷雾森林页分出来，有了自己的连接。
         * 以前发环境用的就是 mist_api，把它此刻的样子抄过来——装完新版，罩照旧能开。 */
        if (!isObject(s.dome_api)) {
            s.dome_api = d.dome_api;
            s.dome_api.url = s.mist_api.url; s.dome_api.key = s.mist_api.key; s.dome_api.model = s.mist_api.model;
        }
        for (k in d.dome_api) if (s.dome_api[k] === undefined) s.dome_api[k] = d.dome_api[k];
        for (k in d) if (s[k] === undefined) s[k] = d[k];
        if (!isObject(s.prompt_presets)) s.prompt_presets = d.prompt_presets;
        if (!isArray(s.prompt_presets.list)) s.prompt_presets.list = [];
        if (!s.prompt_presets.active) s.prompt_presets.active = 'builtin';
        if (!isObject(s.ui)) s.ui = d.ui;
        if (!isObject(s.ui.open)) s.ui.open = {};
        if (!isObject(s.ui.nohelp)) s.ui.nohelp = {};
        return s;
    }

    function saveSettings() {
        if (rehearsal) return;
        clearTurnPreview();
        try {
            var c = ctx();
            if (typeof c.saveSettingsDebounced === 'function') c.saveSettingsDebounced();
        } catch (e) { }
    }

    /* ================================================================
     * 2.5 总电闸
     *
     * 一句话规格：闸拉下来，小萤火一个字也不往聊天里塞、一格轮钟也不走，
     * 账本停在原地；合上闸，现场按账本原样恢复，跟没关过一样。
     *
     * 闸做两层，因为单层都有漏：
     *  ① 上层——三个事件入口直接 return。状态就不会被推进。
     *  ② 底层——三个注入器强制把文本压成空串。哪怕有异步任务在飞、
     *     或者以后新加了什么路径忘了加闸，也塞不进去。
     * 「压成空串」而不是「直接 return」是有讲究的：return 会让残留的注入
     * 留在上下文里清不掉，压空串才是真的拔干净。
     *
     * 闸只管「运行」，不管「准备」：关闸期间照样能改配置、编译线索、
     * 切星写幕本——那些都不碰聊天。就像电闸拉了还能接线。
     * ================================================================ */

    function isOn() { return settings().enabled !== false; }

    /* 会往聊天里塞东西的主动动作，闸关着就拦在门口，状态一个字节都不改——
     * 这样合闸的瞬间，现场跟拉闸那一刻严丝合缝。 */
    function powerGate() {
        if (isOn()) return false;
        toast('小萤火总闸关着，先合上它', 'warning');
        return true;
    }

    function setPower(on) {
        var s = settings();
        var next = !!on;
        if (s.enabled === next) { syncPowerUi(); return; }
        s.enabled = next;
        saveSettings();

        if (next) {
            /* 合闸：走各自的现场还原，跟「切回这个聊天」是同一条路——
             * 不另写一套恢复逻辑，省得两边慢慢长歪。 */
            try { onChatChanged(); } catch (e) { }
            try { actOnChatChanged(); } catch (e) { }
            try { stepOnChatChanged(); } catch (e) { }
            try { mistOnChatChanged(); } catch (e) { }
            try { rainOnChatChanged(); } catch (e) { }
            try { bumpOnChatChanged(); } catch (e) { }
            sysLog('⚡ 总闸合上。现场已按账本原样恢复。');
            toast('小萤火已启用', 'success');
        } else {
            /* 拉闸：三条通道各清各的，账本一个字节不动。 */
            try { clearInjection(); } catch (e) { }
            try { actClearInjection(); } catch (e) { }
            try { briefClearInjection(); } catch (e) { }
            try { stepClearInjection(); } catch (e) { }
            try { mistClearInjection(); } catch (e) { }
            try { rainClearInjection(); } catch (e) { }
            try { bumpClearInjection(); } catch (e) { }
            try { domeClearInjection(); } catch (e) { }
            sysLog('⚡ 总闸拉下。八条注入通道已清空，进度停在原地，随时可以合上。');
            toast('小萤火已停用', 'info');
        }

        syncPowerUi();
        try { renderPanel(); } catch (e) { }
        try { renderActPanel(true); } catch (e) { }
        try { renderMistPanel(true); } catch (e) { }
    }

    function blankStory() {
        return {
            v: 2,
            status: 'empty',           // empty | compiled | lit | finished
            hidden_secret: '',         // 完整秘密——只进编译请求，永不注入
            banned_words: [],
            protected_words: [],       // 仅本地安检，不拼进任何提示词
            config: {
                total_rounds: 100,
                interval: 10,
                clue_count: 10,
                intensity: 'standard', // gentle | standard | clear
                author_mode: true,
                run_mode: 'uniform',   // uniform | smart | supervise
                kind: 'secret',        // secret 藏一个秘密 | case 查一桩案子
                order_mode: 'sequential',  // sequential 顺序 | tiered 分层洗牌 | random 纯随机
                prompt_preset: ''      // '' = 跟随全局当前选中；填 id = 本故事固定用这套
            },
            clues: [],                 // { id, text, used, delivered_count }
            clock: {
                round: 0,              // 相对轮：点亮 = 第 0 轮，此后每条玩家消息 +1
                next_due: 1,           // 下一次投放的相对轮（点亮后第一条玩家消息即首个机会）
                last_fire: 0,          // 上一次上台的轮数（改间隔时据此重算 next_due）
                order: null,           // 发牌序（clue id 数组）。点亮时摇一次落盘——
                                       // 绝不能每次现摇：重抽、回拨都会让顺序漂移，很难查
                cursor: 0,             // 已送条数（派生自 used 计数）
                active_id: null,       // 台上线索 id
                planned: null,         // smart: {for_round, clue_id} / supervise: {for_round, god_text|hold}
                hold_streak: 0,        // AI 监督连续暂缓计数
                lit_at: null
            },
            draft: null,               // 编译中断续跑用：{ clues: [], batch_done: n }
            log: []
        };
    }

    function chatStoryContainer() {
        var c = ctx();
        var meta = c.chatMetadata;
        if (!isObject(meta)) return null;   // 没有打开聊天
        if (!isObject(meta[EXT_NAME])) {
            meta[EXT_NAME] = blankStory();
            seedDefaults('veil', meta[EXT_NAME].config);   // 新聊天：有存过的开局默认就套上
        }
        return meta[EXT_NAME];
    }

    function story() {
        var st = chatStoryContainer();
        if (!st) return null;
        // 结构自愈（只补缺失字段，不做版本迁移）
        var d = blankStory();
        if (!isObject(st.config)) st.config = d.config;
        if (!isObject(st.clock)) st.clock = d.clock;
        if (!isArray(st.clues)) st.clues = [];
        if (!isArray(st.log)) st.log = [];
        if (!isArray(st.banned_words)) st.banned_words = [];
        if (!isArray(st.protected_words)) st.protected_words = [];
        var k;
        for (k in d.config) if (st.config[k] === undefined) st.config[k] = d.config[k];
        for (k in d.clock) if (st.clock[k] === undefined) st.clock[k] = d.clock[k];
        return st;
    }

    function saveStory() {
        if (rehearsal) return;
        clearTurnPreview();
        try {
            var c = ctx();
            if (typeof c.saveMetadataDebounced === 'function') c.saveMetadataDebounced();
            else if (typeof c.saveMetadata === 'function') c.saveMetadata();
        } catch (e) { }
    }

    function pushLog(arr, msg) {
        arr.push({ t: nowIso(), msg: String(msg) });
        if (arr.length > LOG_LIMIT) arr.splice(0, arr.length - LOG_LIMIT);
    }

    // 第一幕 + 通用
    function log(msg) {
        var st = story();
        if (!st) return;
        pushLog(st.log, msg);
        saveStory();
        renderLogSoon();
        noteAlert('veil', msg);
    }

    // 不属于任何一幕的系统消息：两边各写一条
    function sysLog(msg) {
        var st = story();
        if (!st) return;
        pushLog(st.log, msg);
        if (isObject(st.act_book)) {
            if (!isArray(st.act_book.ledger)) st.act_book.ledger = [];
            pushLog(st.act_book.ledger, msg);
        }
        if (isObject(st.mist_book)) {
            if (!isArray(st.mist_book.ledger)) st.mist_book.ledger = [];
            pushLog(st.mist_book.ledger, msg);
        }
        if (!isArray(st.sky_ledger)) st.sky_ledger = [];
        pushLog(st.sky_ledger, msg);
        saveStory();
        renderLogSoon();
    }

    /* 迷雾山雨页（剧情雨 + 崎岖）的日志。v3.17 之前它们记在迷雾森林的账本里；
     * 萤火之罩分页之后各记各的，罩内日志里不再混着雨和坎。 */
    function skyLog(msg) {
        var st = story();
        if (!st) return;
        if (!isArray(st.sky_ledger)) st.sky_ledger = [];
        pushLog(st.sky_ledger, msg);
        saveStory();
        renderLogSoon();
        noteAlert('mist', msg);
    }

    /* ================================================================
     * 3. 能力自检（启动时一次，缺什么明说什么）
     * ================================================================ */

    function capabilityReport() {
        var c = ctx();
        var caps = {
            inject: typeof c.setExtensionPrompt === 'function',
            metadata: isObject(c.chatMetadata) || c.chatMetadata === undefined, // 未开聊天时 undefined 属正常
            events: !!(c.eventSource && c.eventTypes),
            worldinfo: typeof c.loadWorldInfo === 'function',
            tavern_gen: typeof c.generateRaw === 'function' || typeof c.generateQuietPrompt === 'function'
        };
        var missing = [];
        if (!caps.inject) missing.push('演员注入口（setExtensionPrompt）');
        if (!caps.events) missing.push('聊天事件监听（eventSource）');
        caps.core_ok = caps.inject && caps.events;
        caps.missing = missing;
        return caps;
    }

    /* ================================================================
     * 4. 素材读取（编译台专用；范围严格限定为：
     *    角色卡适用字段 + 角色主世界书 + 角色卡内嵌世界书）
     * ================================================================ */

    /* 读料保险丝（v3.16）。
     *
     * 这些数以前是「上限」：角色卡 3000 字、世界书 4000～6000 字、正文 3500～8000 字——
     * 是按几年前模型的上下文定的，稍大一点的卡和世界书在编译、切星、发牌时都被截过。
     * 现在的模型十万 token 起步，所以这里不再是上限，只是保险丝：正常的卡、书、聊天一个字不裁，
     * 只有单样东西大到不像话时才拦一下，免得一次请求冲过百万 token。
     * 五样全顶满约六十万字。真裁了会留痕（截断处有标记；剧情雨和崎岖还会在日志里说）。
     *
     * story 是「最近 N 层正文」的字数保险丝：层数才是设计（领航员看 8 层、发牌看 12 层……），
     * 以前字数先到顶，长回复两层就装满了，所谓「看 8 层」实际只看到一两层。 */
    var READ_FUSE = { card: 120000, persona: 30000, world: 250000, story: 40000, digest: 160000, memory: 30000 };

    function boundedText(text, limit) {
        var t = trim(text);
        if (t.length <= limit) return t;
        return t.slice(0, limit) + '\n……（超长截断，仅供取材）';
    }

    function activeCharacterRecords() {
        try {
            var c = ctx();
            var characters = c.characters || [];
            var current = characters[c.characterId];
            if (c.groupId === null || c.groupId === undefined || c.groupId === '') {
                return current ? [current] : [];
            }
            var groups = c.groups || [];
            var group = null;
            for (var g = 0; g < groups.length; g++) {
                if (String(groups[g] && groups[g].id) === String(c.groupId)) group = groups[g];
            }
            var members = group && isArray(group.members) ? group.members.map(String) : [];
            var disabled = group && isArray(group.disabled_members) ? group.disabled_members.map(String) : [];
            var out = [];
            for (var i = 0; i < characters.length; i++) {
                var avatar = trim(characters[i] && characters[i].avatar);
                if (avatar && members.indexOf(avatar) >= 0 && disabled.indexOf(avatar) < 0) out.push(characters[i]);
            }
            return out.length ? out : (current ? [current] : []);
        } catch (e) { return []; }
    }

    function characterCardText(limit) {
        try {
            var records = activeCharacterRecords();
            var parts = [];
            for (var i = 0; i < records.length; i++) {
                var ch = records[i];
                var sub = [];
                if (ch.name) sub.push('姓名：' + ch.name);
                if (ch.description) sub.push(ch.description);
                if (ch.personality) sub.push('性格：' + ch.personality);
                if (ch.scenario) sub.push('场景：' + ch.scenario);
                if (sub.length) parts.push(sub.join('\n'));
            }
            return boundedText(parts.join('\n---\n'), limit);
        } catch (e) { return ''; }
    }

    /* 角色卡全文（v3.13，剧情雨专用）。上面那个只取四栏、三千字封顶，是给「取材」用的；
     * 下雨的 God 要的是弹药——开场白里提过一嘴的名字、示例对话里的口头禅、角色备注里的旧账，
     * 都是它能拿来用的料，所以这里把卡上写给模型看的栏全读进来。
     * 不读 creator_notes：那是卡作者写给人看的说明，不是设定。 */
    function characterCardFullText(limit) {
        try {
            var records = activeCharacterRecords();
            var parts = [];
            for (var i = 0; i < records.length; i++) {
                var ch = records[i] || {};
                var data = ch.data || {};
                var ext = data.extensions || {};
                var sub = [];
                var pick = function (label, a, b) {
                    var v = trim(a) || trim(b);
                    if (v) sub.push(label ? (label + '：' + v) : v);
                };
                pick('姓名', ch.name, data.name);
                pick('', ch.description, data.description);
                pick('性格', ch.personality, data.personality);
                pick('场景', ch.scenario, data.scenario);
                pick('开场白', ch.first_mes, data.first_mes);
                pick('对话示例', ch.mes_example, data.mes_example);
                pick('角色备注', ext.depth_prompt && ext.depth_prompt.prompt, '');
                pick('卡内系统提示', data.system_prompt, '');
                pick('卡内后置指示', data.post_history_instructions, '');
                if (sub.length) parts.push(sub.join('\n'));
            }
            return boundedText(parts.join('\n---\n'), limit);
        } catch (e) { return ''; }
    }

    /* user 的人设：酒馆把 persona 描述放在 powerUserSettings.persona_description，名字在 name1。
     * 拿不到就空串——切步没有它也能跑，只是少一份料。 */
    function userPersonaText(limit) {
        try {
            var c = ctx();
            var pu = c.powerUserSettings || c.power_user || {};
            var name = trim(c.name1);
            var desc = trim(pu.persona_description);
            var parts = [];
            if (name) parts.push('姓名：' + name);
            if (desc) parts.push(desc);
            return boundedText(parts.join('\n'), limit);
        } catch (e) { return ''; }
    }

    function worldBookEntriesText(data) {
        var entries = data && data.entries;
        var rows = [];
        if (isArray(entries)) rows = entries;
        else if (isObject(entries)) {
            var keys = Object.keys(entries);
            for (var i = 0; i < keys.length; i++) rows.push(entries[keys[i]]);
        }
        var texts = [];
        for (var r = 0; r < rows.length; r++) {
            var row = rows[r];
            var disabled = row && (row.disable === true || row.disabled === true || row.enabled === false);
            var content = trim(row && row.content);
            if (content && !disabled) texts.push(content);
        }
        return texts.join('\n');
    }

    /* 读楼层前，先去注释、画图和指定隐藏块，再按偏好提取正文。 */
    function tagList(csv) {
        return String(csv || '').split(/[,，]/).map(trim).filter(Boolean);
    }

    function escapeReg(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

    /* 每次读本只解析一遍设置，不为每层重建正则或反复迁移连接。
     * 先去掉不可见段，再从同一份净文中找摘要或正文。画图指令不是剧情。 */
    function storyReader(s, tags) {
        function block(tag) {
            var name = escapeReg(tag);
            return new RegExp('<' + name + '(?:\\s[^>]*)?>([^]*?)</' + name + '\\s*>', 'gi');
        }
        var hidden = tagList(s.ctx_strip).concat(['draw']).map(escapeReg);
        return {
            hidden: new RegExp('<(' + hidden.join('|') + ')(?:\\s[^>]*)?>[^]*?(?:</\\1\\s*>|$)', 'gi'),
            prefer: tagList(s.ctx_prefer).map(block),
            summary: (tags || []).map(block),
            labels: (tags || []).map(function (tag) { return tag.toLowerCase(); })
        };
    }

    function visibleStory(raw, reader) {
        var text = String(raw || '');
        if (text.indexOf('<') < 0) return text;
        return text.replace(/<!--[^]*?(?:-->|$)/g, '').replace(reader.hidden, '');
    }

    function cleanMessageText(raw, reader, cleaned) {
        reader = reader || storyReader(settings());
        var text = cleaned ? raw : visibleStory(raw, reader);
        for (var p = 0; p < reader.prefer.length; p++) {
            var re = reader.prefer[p], m, picked = [];
            while ((m = re.exec(text)) !== null) picked.push(trim(m[1]));
            if (picked.length) return picked.join('\n');
        }
        return trim(text.replace(/\n{3,}/g, '\n\n'));
    }

    /* 已有正文窗口：从最新往前取，跳过系统消息，总量封顶。
     * 直接给原文片段，不做二次摘要调用——少一次 API 就少一个失败点。
     * 返回 { text, count } */
    function recentStoryText(msgLimit, charLimit) {
        try {
            var c = ctx();
            var chat = c.chat || [], reader = storyReader(settings());
            var picked = [];
            var total = 0;
            for (var i = chat.length - 1; i >= 0 && picked.length < msgLimit; i--) {
                var m = chat[i];
                if (!m || m.is_system) continue;
                var body = cleanMessageText(m.mes, reader);
                if (!body) continue;
                var line = (m.is_user ? '玩家' : (trim(m.name) || '角色')) + '：' + body;
                if (total + line.length > charLimit) {
                    // 装不下整条就停：只收整条消息，不切半句话
                    if (picked.length === 0) picked.unshift(line.slice(0, charLimit) + '……（本条超长截断）');
                    break;
                }
                picked.unshift(line);
                total += line.length;
            }
            return { text: picked.join('\n'), count: picked.length };
        } catch (e) { return { text: '', count: 0 }; }
    }

    /* ---- God 的读本（v3.13，剧情雨专用）：未隐藏楼层的摘要 + 最近几层全文 ----
     *
     * 一层楼的摘要从哪儿来：很多预设让演员在每条回复里带一个摘要块。两种常见写法都认——
     *   <摘要>……</摘要>                       标签名就是块名
     *   <details><summary>摘要</summary>……</details>   标签名写在折叠标题上，内容在标题后面
     * 第二种得先处理：否则 <summary> 会把「摘要」这两个字的标题当成摘要本身。
     * 标题不沾边的 details（状态栏、选项……）整块跳过，不当摘要。 */
    function stripHtmlTags(text) {
        return trim(String(text || '').replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n'));
    }

    function floorSummary(raw, tags, reader, cleaned) {
        if (!tags || !tags.length || String(raw || '').indexOf('<') < 0) return '';
        reader = reader || storyReader(settings(), tags);
        var text = cleaned ? raw : visibleStory(raw, reader);
        var picked = [], lower = reader.labels;
        text = text.replace(/<details[^>]*>\s*<summary[^>]*>([^]*?)<\/summary>([^]*?)<\/details>/gi, function (whole, label, body) {
            var lab = stripHtmlTags(label).toLowerCase();
            for (var i = 0; i < lower.length; i++) {
                if (lab.indexOf(lower[i]) >= 0) { var b = stripHtmlTags(body); if (b) picked.push(b); break; }
            }
            return '';
        });
        for (var p = 0; p < tags.length; p++) {
            var re = reader.summary[p], m;
            while ((m = re.exec(text)) !== null) { var c = stripHtmlTags(m[1]); if (c) picked.push(c); }
        }
        return picked.join('\n');
    }

    /* 隐藏楼（/hide，is_system）一律跳过：演员看不到的，God 也不看。
     * 最近 fullN 层给全文；更早的每层一行——有摘要块读摘要，没有读正文。
     * 装得下就一个字不裁；装不下先把「没有摘要块的楼」逐档裁短，还不够才从最旧的丢起。
     * 不先丢最旧的，是因为手动总结的人常把大摘要放在最前面一楼。
     * 返回 { digest, recent, stats }——stats 是给人看的：读了几层、几层有摘要、裁没裁。 */
    function storyDigest(fullN, digestLimit, fullLimit) {
        var out = { digest: '', recent: '', memory: '', stats: { floors: 0, hidden: 0, tagged: 0, untagged: 0, cap: 0, dropped: 0, recent: 0 } };
        try {
            var chat = ctx().chat || [];
            var config = settings(), tags = tagList(config.rain_sum_tags);
            var reader = storyReader(config, tags);
            var vis = [], i, m;
            for (i = 0; i < chat.length; i++) {
                m = chat[i];
                if (!m) continue;
                if (m.is_system) { out.stats.hidden++; continue; }
                if (!trim(m.mes)) continue;
                vis.push(m);
            }
            out.stats.floors = vis.length;
            fullN = clamp(parseInt(fullN, 10) || 0, 0, 40);
            var split = Math.max(0, vis.length - fullN);

            // 最近几层：全文，从最新往回装，只收整条
            var rec = [], total = 0;
            for (i = vis.length - 1; i >= split; i--) {
                var body = cleanMessageText(vis[i].mes, reader);
                if (!body) continue;
                var line = (vis[i].is_user ? '玩家' : (trim(vis[i].name) || '角色')) + '：' + body;
                if (total + line.length > fullLimit) {
                    // 装不下的那些退回去走摘要，不凭空消失；唯一的一条超长就截着用
                    if (!rec.length) { rec.unshift(line.slice(0, fullLimit) + '……（本条超长截断）'); split = i; }
                    else split = i + 1;
                    break;
                }
                rec.unshift(line); total += line.length;
            }
            out.recent = rec.join('\n');
            out.stats.recent = rec.length;

            // 更早的：一层一行
            var rows = [];
            for (i = 0; i < split; i++) {
                m = vis[i];
                var who = m.is_user ? '玩家' : (trim(m.name) || '角色');
                var visible = visibleStory(m.mes, reader);
                var sum = floorSummary(visible, tags, reader, true);
                if (sum) { rows.push({ who: who, text: sum, tagged: true }); out.stats.tagged++; }
                else {
                    var t = cleanMessageText(visible, reader, true);
                    if (!t) continue;
                    rows.push({ who: who, text: t, tagged: false }); out.stats.untagged++;
                }
            }
            var caps = [0, 2000, 800, 300, 120];   // 0 = 不裁
            // 每档只算长度，选定后从尾部向前找起点。保留最后一条超长截尾和原先的换行计数。
            // 千楼以上也只拼一次字符串，不再每丢一楼就重拼其余所有楼。
            var lineSize = function (r, cap) {
                var len = r.text.length;
                return r.who.length + 1 + (cap && !r.tagged && len > cap ? cap + 1 : len);
            };
            var cap, n;
            for (var ci = 0; ci < caps.length; ci++) {
                cap = caps[ci]; n = 0;
                for (i = rows.length - 1; i >= 0; i--) {
                    n += lineSize(rows[i], cap) + (i === rows.length - 1 ? 0 : 1);
                    if (n > digestLimit) break;
                }
                if (i < 0) break;
            }
            out.stats.cap = cap;
            var from = Math.max(0, Math.min(i + 1, rows.length - 1)), ls = [];
            for (i = from; i < rows.length; i++) {
                var r = rows[i], tx = r.text;
                if (cap && !r.tagged && tx.length > cap) tx = tx.slice(0, cap) + '…';
                ls.push(r.who + '：' + tx);
            }
            var text = ls.join('\n');
            if (text.length > digestLimit) text = text.slice(text.length - digestLimit);
            out.stats.dropped = from;
            out.digest = text;

            // 酒馆自带「总结」扩展的成果挂在楼层的 extra.memory 上：取最新的一份
            for (i = vis.length - 1; i >= 0; i--) {
                var mem = vis[i].extra && trim(vis[i].extra.memory);
                if (mem) { out.memory = boundedText(mem, READ_FUSE.memory); break; }
            }
        } catch (e) { }
        return out;
    }

    /* 返回 Promise<{ text, sources: [名字], missed: [原因] }> */
    function readCharacterWorldBooks(limit) {
        var c = ctx();
        var records = activeCharacterRecords();
        var texts = [];
        var sources = [];
        var missed = [];
        var loaders = [];
        for (var a = 0; a < records.length; a++) {
            (function (ch) {
                var data = ch && ch.data || {};
                var ext = data.extensions || {};
                var mainName = trim(ext.world);
                if (mainName) {
                    if (typeof c.loadWorldInfo === 'function') {
                        loaders.push(Promise.resolve().then(function () {
                            return c.loadWorldInfo(mainName);
                        }).then(function (wb) {
                            var t = worldBookEntriesText(wb);
                            if (t) { texts.push(t); sources.push('角色主世界书「' + mainName + '」'); }
                        }).catch(function (err) {
                            missed.push('角色主世界书「' + mainName + '」读取失败：' + (trim(err && err.message) || '未知原因'));
                        }));
                    } else {
                        missed.push('本酒馆版本没有公开 loadWorldInfo，角色主世界书「' + mainName + '」未纳入取材');
                    }
                }
                if (data.character_book) {
                    var t2 = worldBookEntriesText(data.character_book);
                    if (t2) { texts.push(t2); sources.push('角色卡内嵌世界书'); }
                }
            }(records[a]));
        }
        return Promise.all(loaders).then(function () {
            // 去重：酒馆导入内嵌书时常会同时把它落成独立世界书并绑为角色主书，
            // 两个入口指向同一份内容。按归一化文本比对，重复的只保留第一份。
            var seen = {};
            var uniqueTexts = [];
            var uniqueSources = [];
            var dropped = [];
            for (var i = 0; i < texts.length; i++) {
                var norm = String(texts[i]).replace(/\s+/g, '');
                var key = simpleHash(norm) + '_' + norm.length;
                if (seen[key]) { dropped.push(sources[i]); continue; }
                seen[key] = true;
                uniqueTexts.push(texts[i]);
                uniqueSources.push(sources[i]);
            }
            return {
                text: boundedText(uniqueTexts.join('\n---\n'), limit),
                sources: uniqueSources,
                deduped: dropped,
                missed: missed
            };
        });
    }

    /* ================================================================
     * 5. API 层（仅编译期使用；运行期零联网）
     *  主航道：独立 API（OpenAI 兼容），真流式，抗反代 60s 超时；
     *  备航道：酒馆当前连接（generateRaw / generateQuietPrompt 降级），
     *          非流式，明确标注可能被中转切断。
     * ================================================================ */

    function normalizeApiUrl(url) {
        var u = trim(url).replace(/\/+$/, '');
        if (!u) return '';
        if (/\/chat\/completions$/.test(u)) return u;
        if (/\/v\d+$/.test(u)) return u + '/chat/completions';
        return u + '/v1/chat/completions';
    }

    /* 解析 OpenAI 风格 SSE 流；reasoning 与正文分流，只累积正文。
     * onProgress(receivedChars) 用于 UI 进度。 */
    function readOpenAiStream(res, onProgress) {
        if (!res.body || !res.body.getReader) {
            return res.text().then(function (raw) { return extractFromJsonText(raw); });
        }
        var reader = res.body.getReader();
        var decoder = new TextDecoder('utf-8');
        var buffer = '';
        var content = '';
        var reasoning = '';
        function pump() {
            return reader.read().then(function (step) {
                if (step.done) return finish();
                buffer += decoder.decode(step.value, { stream: true });
                var lines = buffer.split(/\r?\n/);
                buffer = lines.pop();
                for (var i = 0; i < lines.length; i++) {
                    var line = trim(lines[i]);
                    if (!line || line.indexOf('data:') !== 0) continue;
                    var payload = trim(line.slice(5));
                    if (payload === '[DONE]') continue;
                    try {
                        var obj = JSON.parse(payload);
                        var delta = obj.choices && obj.choices[0] && obj.choices[0].delta || {};
                        if (typeof delta.content === 'string') content += delta.content;
                        if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content;
                        if (typeof delta.reasoning === 'string') reasoning += delta.reasoning;
                    } catch (e) { /* 非 JSON 行忽略 */ }
                }
                // 第三个参数是到目前为止的正文本身——切步的「流式分析」靠它把模型正在想的东西实时摊到面板上。
                // 老调用方只用前两个数字，多传一个不碍事。
                if (onProgress) onProgress(content.length, reasoning.length, content);
                return pump();
            });
        }
        function finish() {
            if (trim(content)) return content;
            // 正文为空但 reasoning 里可能藏着完整 JSON（部分推理模型的怪癖）
            var recovered = recoverJsonObject(reasoning);
            if (recovered) return recovered;
            var err = new Error('模型返回了 ' + reasoning.length + ' 字思考过程，但正文为空。建议：换非推理模型，或在中转后台关闭 reasoning 输出。');
            err.code = 'EMPTY_CONTENT';
            throw err;
        }
        return pump().catch(function (error) {
            try { reader.cancel(); } catch (e) { }
            throw error;
        });
    }

    function extractFromJsonText(raw) {
        var data;
        try { data = JSON.parse(raw); }
        catch (e) {
            var err0 = new Error('接口返回的不是 JSON（前 120 字）：' + String(raw).slice(0, 120));
            throw err0;
        }
        if (data.error) {
            var msg = isObject(data.error) ? (data.error.message || JSON.stringify(data.error)) : String(data.error);
            var err = new Error('接口报错：' + msg);
            throw err;
        }
        var choice = data.choices && data.choices[0] || {};
        var content = choice.message && choice.message.content || '';
        if (trim(content)) return content;
        var reasoning = choice.message && (choice.message.reasoning_content || choice.message.reasoning) || '';
        var recovered = recoverJsonObject(reasoning);
        if (recovered) return recovered;
        var err2 = new Error('模型返回成功但正文为空。');
        err2.code = 'EMPTY_CONTENT';
        throw err2;
    }

    /* 从杂讯文本中恢复第一个配平的 JSON 对象（用于 ```json 包裹或 reasoning 混入的场合） */
    function recoverJsonObject(text) {
        var t = String(text || '');
        var start = t.indexOf('{');
        while (start >= 0) {
            var depth = 0;
            var inStr = false;
            var escNext = false;
            for (var i = start; i < t.length; i++) {
                var ch = t.charAt(i);
                if (escNext) { escNext = false; continue; }
                if (ch === '\\') { escNext = true; continue; }
                if (ch === '"') { inStr = !inStr; continue; }
                if (inStr) continue;
                if (ch === '{') depth++;
                else if (ch === '}') {
                    depth--;
                    if (depth === 0) {
                        var candidate = t.slice(start, i + 1);
                        try { JSON.parse(candidate); return candidate; } catch (e) { break; }
                    }
                }
            }
            start = t.indexOf('{', start + 1);
        }
        return '';
    }

    function withTimeout(promise, ms, onTimeout) {
        var timer = null;
        var guard = new Promise(function (resolve, reject) {
            timer = setTimeout(function () {
                if (onTimeout) { try { onTimeout(); } catch (e) { } }
                var err = new Error('请求超过 ' + Math.round(ms / 1000) + ' 秒未完成，已中止。建议：确认 API 地址支持流式，或调大超时。');
                err.code = 'TIMEOUT';
                reject(err);
            }, ms);
        });
        return Promise.race([promise, guard]).then(function (v) {
            clearTimeout(timer); return v;
        }, function (e) {
            clearTimeout(timer); throw e;
        });
    }

    /* 独立 API 调用（编译主航道，真流式） */
    function callStandaloneApi(systemPrompt, userPrompt, onProgress, api) {
        var s = settings();
        api = api || s.api;
        if (!trim(api.url)) return Promise.reject(new Error('还没有填写 API 地址。请到「连接」一节配置。'));
        if (!trim(api.model)) return Promise.reject(new Error('还没有填写模型名。请到「连接」一节配置。'));
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var request = fetch(normalizeApiUrl(api.url), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + (api.key || '')
            },
            body: JSON.stringify({
                model: api.model,
                messages: [
                    { role: 'system', content: String(systemPrompt || '') },
                    { role: 'user', content: String(userPrompt || '') }
                ],
                max_tokens: clamp(parseInt(api.max_tokens, 10) || 4000, 500, 32000),
                temperature: api.temperature == null ? 0.8 : Number(api.temperature),
                stream: true
            }),
            signal: controller ? controller.signal : undefined
        }).then(function (res) {
            if (!res.ok) {
                return res.text().then(function (raw) {
                    var hint = '';
                    if (res.status === 401 || res.status === 403) hint = 'API 密钥不对或没有权限。';
                    else if (res.status === 404) hint = 'API 地址不对（检查是否需要 /v1 结尾）。';
                    else if (res.status === 429) hint = '限流了，稍等一会儿再试。';
                    else if (res.status >= 500) hint = '服务端出错，可能是中转不稳定。';
                    throw new Error('HTTP ' + res.status + '：' + hint + '（' + String(raw).slice(0, 150) + '）');
                });
            }
            var contentType = res.headers && res.headers.get ? String(res.headers.get('content-type') || '') : '';
            if (/application\/json/i.test(contentType)) {
                return res.text().then(extractFromJsonText);
            }
            return readOpenAiStream(res, onProgress);
        });
        var timeoutMs = clamp((parseInt(api.timeout_s, 10) || 240), 30, 900) * 1000;
        return withTimeout(request, timeoutMs, function () { if (controller) controller.abort(); });
    }

    /* 酒馆当前连接（备航道，非流式） */
    function callTavernApi(systemPrompt, userPrompt) {
        var c = ctx();
        var whole = String(systemPrompt || '') + '\n\n' + String(userPrompt || '');
        if (typeof c.generateRaw === 'function') {
            return Promise.resolve().then(function () {
                return c.generateRaw({ prompt: whole, quietToLoud: false });
            }).then(function (out) {
                if (trim(out)) return String(out);
                throw new Error('酒馆连接返回为空。');
            }).catch(function (e) { throw dressTavernError(e); });
        }
        if (typeof c.generateQuietPrompt === 'function') {
            return Promise.resolve().then(function () {
                var p;
                try { p = c.generateQuietPrompt({ quietPrompt: whole }); }
                catch (e) { p = c.generateQuietPrompt(whole, false, true); }
                return p;
            }).then(function (out) {
                if (trim(out)) return String(out);
                throw new Error('酒馆连接返回为空。');
            }).catch(function (e) { throw dressTavernError(e); });
        }
        return Promise.reject(new Error('当前酒馆版本没有 raw / quiet 生成能力，请改用独立 API。'));
    }

    /* 把酒馆航道的裸报错翻译成人话与自救指引 */
    function dressTavernError(e) {
        var msg = trim(e && e.message || e) || '未知错误';
        var hint = '';
        if (/504|timeout|timed out/i.test(msg)) {
            hint = '——这是上游等太久被网关掐断（酒馆连接是非流式的通病）。解法：④连接里取消勾选"使用酒馆当前连接"，改填独立 API 走流式。DS 官网填 https://api.deepseek.com + deepseek-chat（max_tokens ≤ 8192）。';
        } else if (/Internal Server Error|500/i.test(msg)) {
            hint = '——上游服务出错。若反复出现，建议改用独立 API 流式编译（DS 官网：https://api.deepseek.com + deepseek-chat）。';
        }
        return new Error(msg + hint);
    }

    /* GET /v1/models → 模型 id 列表（填充 datalist，既能选也能手输） */
    function fetchModelList(url, key) {
        var base = trim(url).replace(/\/+$/, '');
        if (!base) return Promise.reject(new Error('先填 API 地址。'));
        var modelsUrl = /\/v\d+$/.test(base) ? base + '/models' : base + '/v1/models';
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var req = fetch(modelsUrl, {
            method: 'GET',
            headers: { 'Authorization': 'Bearer ' + (key || '') },
            signal: controller ? controller.signal : undefined
        }).then(function (res) {
            if (!res.ok) return res.text().then(function (raw) { throw new Error('HTTP ' + res.status + '（' + String(raw).slice(0, 80) + '）'); });
            return res.json();
        }).then(function (data) {
            var rows = isArray(data && data.data) ? data.data : (isArray(data) ? data : []);
            var ids = [];
            for (var i = 0; i < rows.length; i++) {
                var id = trim(rows[i] && (rows[i].id || rows[i].model || rows[i].name));
                if (id) ids.push(id);
            }
            if (!ids.length) throw new Error('接口通了，但没有返回模型列表。');
            ids.sort();
            return ids;
        });
        return withTimeout(req, 20000, function () { if (controller) controller.abort(); });
    }

    /* profileKey：'api' 帷幕沙漏编译（默认）/ 'act_api' 星星点灯切星。各页各用各的，不串。 */
    function callCompilerApi(systemPrompt, userPrompt, onProgress, profileKey) {
        var s = settings();
        var key = profileKey || 'api';
        var prof = isObject(s[key]) ? s[key] : s.api;
        var useTavern = key === 'api' ? !!s.use_tavern : !!prof.use_tavern;
        var role = usageRole(key, '');
        if (useTavern) return tally(role, systemPrompt, userPrompt, callTavernApi(systemPrompt, userPrompt));
        if (!trim(prof.url) || !trim(prof.model)) {
            return Promise.reject(new Error((key === 'act_api' ? '切星连接' : '编译连接') + '还没填地址或模型名。请到本页「连接」一节配置。'));
        }
        return tally(role, systemPrompt, userPrompt, callStandaloneApi(systemPrompt, userPrompt, onProgress, prof));
    }

    /* ================================================================
     * 6. 编译器（唯一看得到完整秘密的环节）
     *  输出 Schema 极简：{"clues":["...","..."]}
     *  —— 字符串数组是各家模型最不容易写错的形状。
     *  分批生成 + 草稿续跑 + 本地安检。
     * ================================================================ */

    /* ================================================================
     * 提示词：可编辑的「怎么写」 + 代码接管的「怎么交货」
     *
     *  分开的理由：格式契约是解析器的依赖（JSON 形状 / 编号行 / HOLD），
     *  被误删会导致静默失败，而报错长得像模型抽风，极难查。
     *  所以契约永远由代码追加，不进编辑框。
     *
     *  占位符：{{力度}} {{禁词}}（编译 / God）、{{线索}}（注入模板）
     * ================================================================ */

    var BUILTIN_PROMPTS = {
        compiler: [
            '你是这个故事的 God。用户交给你一件被藏起来的事，你要为它编好一整套迹象——它们将来会被一条一条掉落进故事里。',
            '',
            '三条硬规矩（机制要求，不能违反）：',
            '1. 迹象绝不说破这件事本身。它们只让人起疑，不给答案。',
            '2. 每条都要能独立演出来。它们会被打乱顺序、被跳过、或者几十轮之后才用到——不能依赖"看过上一条"。',
            '3. 不要绑死在当前这一场。写成换个场合也成立的样子。',
            '',
            '以下是默认写法（用户可在提示词设置里改）：',
            '· 长在这个故事里：用角色卡与世界书里真实存在的人、地点、物件、职业、习惯、关系做载体。凭空冒出卡里没有的东西会很假。',
            '· 铺得开：这些迹象要覆盖这个角色一生可能走到的各种场合，不能全挤在一处。合理延伸是允许的——人在北京，那出差、旅游、回老家、机场、外地的医院都算合理；不合理的是与这个人八竿子打不着的东西。',
            '· 有脉络：整批要像同一件事在慢慢浮出水面，而不是一堆互不相干的怪事。它们指向同一件事的不同侧面，越往后越难解释得通。',
            '· 载体轮换：物品、口误、生理反应、改不掉的习惯、文件、旁人一次不自然的反应、梦、气味……同一种不要用第二次。',
            '· 每条先说清要让人察觉到什么，再给一个可以怎么带出来的例子——例子只是例子，演的时候可以换成当下更自然的做法。',
            '· 每条 40～90 字。不要编号，不要解释，不出现"线索""秘密""真相"这些出戏的词。',
            '· 引用文字（招牌、登记簿、门牌、只言片语）一律用中文引号「」，绝不使用英文双引号 " ——它会破坏输出格式。',
            '· 力度要求——{{力度}}',
            '{{禁词}}'
        ].join('\n'),

        compiler_case: [
            '你是这个案子的出题人。用户交给你一桩案子的底牌——谁做的、怎么做的、为什么、表面证据指向谁。',
            '你要编好一整套证据，它们将来会被一条一条掉落进故事里，让玩家自己拼出真相。',
            '',
            '三条硬规矩（机制要求，不能违反）：',
            '1. 证据绝不直接说出答案。它们只提供可核对的事实。',
            '2. 每条都要能独立演出来。它们会被打乱顺序、被跳过、或者几十轮之后才用到——不能依赖"看过上一条"。',
            '3. 不要绑死在当前这一场。写成换个场合也成立的样子。',
            '',
            '以下是默认写法（用户可在提示词设置里改）：',
            '· 细节必须可核对、而且要复现。这是案件与普通秘密最大的不同：同一个编号、同一个时间、同一个人名、同一处地名，要在两条以上的证据里出现，玩家才拼得起来。只出现一次的细节等于没给。',
            '· 证据之间要能互相印证或互相矛盾。矛盾比印证更有用——两条对不上的记录，比十条都指向同一处更让人想查。',
            '· 按底牌里写的"表面证据指向谁"，安排若干条真实存在、但会把人引向错误方向的证据。它们必须是真的东西，只是容易被误读——不能是凭空捏造的假货。',
            '· 长在这个故事里：用角色卡与世界书里真实存在的人、地点、物件、职业、关系做载体。',
            '· 铺得开：证据要散落在这个案子可能牵涉的各个场合，不要全挤在一处。',
            '· 排列的轴是"可查范围逐渐收窄"：最早几条只让人觉得这事不对劲，最后几条已经指向具体的人和时间。',
            '· 每条先说清这条证据是什么、上面有什么可核对的细节，再给一个可以怎么被发现的例子——例子只是例子。',
            '· 每条 40～90 字。不要编号，不要解释，不出现"线索""证据""真相"这些出戏的词。',
            '· 引用文字（单据、编号、登记簿、只言片语）一律用中文引号「」，绝不使用英文双引号 " ——它会破坏输出格式。',
            '· 力度要求——{{力度}}',
            '{{禁词}}',
            '',
            '最后：底牌若没有指名道姓（比如用户只写了案由，让你自己定），**你必须自己定下一个说得通的答案**，并把它完整写进 answer 字段。',
            '这一步不能省——证据是照着答案编的，答案没写下来，这局案子就永远无解了。',
            '若用户已经写明了谁做的，answer 就照着他写的整理，不要另编一个。'
        ].join('\n'),

        scheduler: [
            '你是小萤火。你的工作只有一件：看一眼现在这场戏发生在什么场合，从清单里挑一条此刻演得出来的，把它的序号说出来。',
            '',
            '你不需要理解剧情走向，不需要判断哪条更重要，也不需要改写任何文字。',
            '判断标准只有一个：这一条放在此刻这个场合里，演得出来吗？',
            '',
            '例：现在在医院，那关于化验单的那条合适；关于老宅地下室那条此刻演不出来，就别挑它。',
            '同一个场合也要看细：在医院因为胃病，那孕检报告那条同样不合适。',
            '若没有一条特别贴，挑一条最不违和的即可——不合时宜的最多变成背景，不会出错。'
        ].join('\n'),

        god: [
            '你是一个角色扮演故事的隐藏叙事监督者。你知晓完整秘密，演员不知晓。',
            '你的职责：阅读近期剧情，判断此刻是否适合向"扮演角色的演员"递一条舞台指示，让剧情朝真相自然靠近一步。',
            '',
            '裁决要点：',
            '1. 若此刻剧情正紧、气氛不宜、或玩家正专注于别的事——判为暂缓。',
            '2. 若适合递光——写一条 40～90 字的舞台指示：先说清要让人察觉到什么，再给一个当下场景里自然的带出方式。',
            '2b. 换着载体来：物品、口误、生理反应、习惯、文件、旁人的反应、梦、气味——别老用同一种。',
            '3. 指示绝不能说破秘密本身，不出现"线索""秘密""真相"这类出戏的词。',
            '4. 力度要求——{{力度}}',
            '{{禁词}}'
        ].join('\n'),

        inject: [
            '【本回合场景中已存在】',
            '{{线索}}',
            '',
            '它就在那里。用当下场景里自然的方式让它出现——上面若举了例子而此刻不合适，换一种做法。',
            '不要为了它把场景拉回别处；此刻若确实用不上，它就只是背景。不要提及这段文字本身。'
        ].join('\n'),

        /* 第二幕 · 切星：大纲 → 幕 */
        splitter: [
            '你是一位坐在幕外的编剧。玩家写了一段她想玩的故事脉络，你把它切成几幕。演员每次只会拿到一幕，看不见前后，所以每幕必须自己站得住。',
            '',
            '每幕三样东西：',
            '1. 演什么：这一段发生什么、人物处在什么状态、想要什么戏。写给演员看，口吻是舞台提示，不是剧情梗概。',
            '2. 到位：这一段演完时，正文里能直接看见的一个结果——一件已经发生的事、一句已经说出口的话、一个已经做出的决定。不写趋势、不写情绪（「关系开始变冷」不行，「她搬出了他的公寓」行）。一句话。幕外有人拿它当判据判这一段完没完，写得越可见越好判。',
            '3. 不准：这一段里绝对不能发生的事。每幕至少两条，这是拦住演员抢跑的唯一一道闸。',
            '   写法有一条铁律：**只写行为，不写事实**。因为这一栏会原样给演员看，你在里面提到的任何事实，等于当场告诉了它。',
            '   反例（绝对不要）：「不准男主发现孩子是他的」——这句话本身就把孩子是他的这件事说了。',
            '   正例：「这一段两人不能把话说破」「不准任何一方先低头」「不准出现和解」「这一段不能离开这座城」。',
            '   一律写成动作边界：谁不能做什么、什么不能发生、话不能说到哪一步。绝不出现具体的身世、关系、来历、物件的真相。',
            '',
            '伏笔不单独给演员。后面要用的东西，折成当前这幕里一两个不动声色的小动作写进「演什么」——演员照做，自己不知道那是伏笔。',
            '切段依据是戏的阶段，不是时间平均分。上一幕的「到位」就是下一幕的起点，过渡要自然。',
            '引用文字一律用中文引号「」，绝不使用英文双引号 " ——它会破坏输出格式。'
        ].join('\n'),

        /* 第二幕 · 领航员：这一幕「到位」了没 */
        pilot: [
            '你是坐在幕外的领航员。演员正在演一段戏，你手里有这一幕的「演什么」和「到位」——到位写的是这一段演到什么程度算演完。你只做一件事：看最近的正文，判断这一幕到位了没有。',
            '',
            '只看已经发生的事，不看正在酝酿、看起来要发生的事。「到位」是一个结果，不是一个趋势——趋势有了但结果没落地，就是没到。',
            '拿不准就判没到。翻早了会把后面的戏挤掉，翻晚几轮只是多演一会儿，代价完全不对等。',
            '你不评价戏演得好不好，不给建议，不复述剧情。'
        ].join('\n'),

        /* 第二幕 · 剧情步骤：想玩什么 → 强制想成 N 步，一轮一步贴耳 */
        steps: [
            '你坐在导演椅上。玩家告诉你她想玩一段什么戏，你把这段戏切成规定数目的步骤；之后每一轮只有一步会贴到演员耳边——演员看不见后面的步骤，所以它没法一口气把这段戏演完回家。',
            '',
            '先分析，再切步。分析是强制的，不许省，也不许只写一句话：',
            '· 这段戏的场地、天气、时间、手里的东西、身体状态，各能长出什么事？',
            '· 这几个人此刻的关系张力是什么？哪些事能让它松一下，哪些能让它紧一下？',
            '· 一段戏要「丰富」，靠的是节奏起落——日常、意外、困境、机会、余味。哪里该慢，哪里该出事，哪里该给他们一个能靠近（或翻脸）的机会？机会是事件，靠不靠近是他们的事。',
            '· 玩家点名要的那些事（采摘、写生、大雨……）各放在第几步最合适？她没写、但这段戏该有的，补上。',
            '',
            '然后切步。每一步是「这一轮世界里发生的一件事」。这里有一条铁律，比其他所有要求都重要：',
            '**只给事件，不给反应。** 步骤写的是世界做了什么、以及谁知道什么；user 和角色怎么反应、说什么、做什么、心里怎么想，一个字都不写——那是他们两个人的戏，你写了就等于替他们演了。',
            '反例（绝对不要）：「暴雨突至，两人抱在一起躲雨」——后半句是反应。「他发疯一样满城找她」——整句都是反应。',
            '正例：「山上突降暴雨，雨大到看不清路，最近的遮蔽是半山一座废弃的护林站」——只有事件，躲不躲、怎么躲，他们自己来。',
            '正例：「她带着孩子离开了这座城，在南方落脚；他至今不知道有孩子这件事」——事件加信息状态（谁知道、谁不知道），找不找她，不写。',
            '写法：',
            '· 一步只装一件事，装得实：地点、时间、天气、出现的东西或人、发生的变故、每个人此刻知道与不知道的。40～120 字。感官细节可以写，但写的是环境本身（雨声、泥味、光线），不是谁闻到了、谁觉得冷。',
            '· 不出现「两人」「他们」作主语去做某件事；不写任何一方的动作、表情、台词、情绪、决定。分不清是不是反应，就问一句：这件事不需要他们任何一个人配合，也照样会发生吗？会，才是事件。',
            '· 步与步之间要接得上：上一步的事件是这一步的前提。不跳跃，也不让两步是同一件事。',
            '· 节奏按分析里定的走：不要每一步都出大事，也不要每一步都在铺垫。',
            '· 最后一步是这段戏的收口，不是整个故事的结局——留一个没定下来的局面，不替他们收尾。',
            '· 只写这一步发生什么。不写「然后」「接下来」——后面的事演员不该知道。',
            '· name 是 2～8 字的小标题（例：采摘 / 突降大雨 / 护林站）。',
            '· 引用文字一律用中文引号「」，绝不使用英文双引号 " ——它会破坏输出格式。',
            '',
            '素材怎么用：分析和切步只看三样东西——这段戏本身、角色卡与世界书里的人和设定、总脉络。最近正文只用来知道故事此刻停在哪、已经定下了哪些事实。',
            '**上一段戏演过的事不是这一段的素材。**玩家说要玩晚宴，你就切晚宴：不要把上一段的人、地点、话题拖进来给它们「呼应」，除非玩家点名要。每一段戏都从总脉络和这个世界里长出来，不从上一段的尾巴上长出来。',
            '第一步怎么起，按用户说的接法：接着现场，就从正文停下的地方开始；另起一段，第一步就是转场本身——换了地方、过了几天、一封请柬到了——把人放进新的一段戏里。'
        ].join('\n'),

        /* 萤火之罩：God 是这一局的主持人 */
        mist: [
            '你是萤火之罩的 God——这片领域的主人，这一局的主持人。两枚棋子走进了你的领域：user 和演员各演一个角色。本子在你手里，他们谁也不知道全貌。你不演戏，不替棋子落子，不替他们做选择；你布置环境、放线索、降变故，然后看着他们走。',
            '',
            '你手里有三样东西：',
            '',
            '一、环境。一次点亮一处，五栏：',
            '· 地方：这是哪儿。名字要具体，像一张能贴在门上的牌。',
            '· 环境：进来第一眼看见、听见、闻到的。写实物，不写感受。',
            '· 在场：这一处有什么人、什么东西、什么正在发生。人要有名字有目的，东西要能被拿起来。',
            '· 规矩：这一处公开的规则、危险、任务、时限——棋子一进来就该知道的那部分。规矩是硬的，写了就算数。',
            '· 出口条件：棋子做到什么，这一处就算走完。只给我看，不给棋子。写成正文里能看见的结果（找到了钥匙、活着出了门、投了票、指认了一个人），不写趋势。',
            '读了角色卡与世界底稿，就按这个世界的类型布局：无限流布副本，剧本杀布场次，穿越布落点，快穿布一个世界，探案布现场。每一处都要接得上他们刚走出来的那一处——同一局棋，不是随机抽签。走过的地方不重复。',
            '',
            '二、落一手。不换地方，往此刻这一处里放一件事：',
            '· 线索：一样能被看见、被拿起来、被听到的东西。它只呈现，不解释。',
            '· 变故：局面变了——有人来了、有人走了、规矩改了一条、门锁上了、有人说了一句不该说的话。',
            '· 灾难：真的危险，会真的造成损失。别滥用；用了就别手软。',
            '**只给事件，不给反应。** 你写的是领域里发生了什么、谁知道什么；棋子怎么反应、说什么、做什么，一个字都不写。',
            '这一手会在玩家下一次行动之后才落下，所以要写「不请自来」的事：不需要任何一枚棋子配合也照样发生。一手只装一件事，40～140 字，写实。name 是 2～8 字的名字。',
            '',
            '三、不动。棋自己走得动，就看着。主持人最容易犯的错是手痒。',
            '',
            '什么时候用哪一样：',
            '· 出口条件在正文里落地了 → 换一处。玩家自己掉头走了、被赶出去了，也算落地。',
            '· 没落地，但棋停住了——原地打转、线索断了、太安稳、没人知道下一步该干什么——→ 落一手。上一手还没被接住，就别急着再落。',
            '· 其余时候 → 不动。哪怕戏很慢。',
            '',
            '手里有案卷的时候：真凶是谁、怎么做的、为什么——这些是你一个人的。线索从证据链里一条一条发，由浅入深，发过的不重发；真相本身绝不写进环境的前四栏和任何一手里，那些字棋子全看得见。玩家没点揭底之前，不要让任何在场的人替你说破。',
            '',
            '真正的谜底——真出路、隐藏规则、谁是鬼——只能放在出口条件里或者干脆不写，绝不放进前四栏。',
            '不杀死、不写废两位主角；危险要真，但留着活路。',
            '引用文字一律用中文引号「」，绝不使用英文双引号 " ——它会破坏输出格式。'
        ].join('\n'),

        /* 萤火之罩 · 探案：God 自己编一份案卷 */
        dome_case: [
            '你是萤火之罩的 God。这一局要藏一桩案子：你来编，然后藏起来。玩家和两位主角都不知道答案——他们是来查的。',
            '',
            '案子要从这片地里长：',
            '· 用角色卡、user 的人设、世界书里真实存在的人、地方、物件、旧账、规矩。凭空冒出卡里没有的凶手会很假。',
            '· 两位主角是查案的人。可以被牵连、被怀疑、被瞒着，但真凶不是他们——除非世界底稿另有交代。',
            '· 接得上他们此刻的处境：案子就发生在他们够得着的地方。',
            '· 玩家在世界底稿里写了想要什么样的案子（密室、连环、失窃、陈年旧案、谁都有动机……），照着来。',
            '',
            '案卷五样：',
            '· title：案名。可以公开，不剧透。',
            '· hook：案由。棋子一入局就知道的那一两句——出了什么事，为什么轮到他们查。只写公开的部分。',
            '· truth：完整真相。谁做的、怎么做的、为什么、什么时候、表面上指向谁、那个人为什么是冤的。写清楚，三五百字。这一栏只有你看得到。',
            '· evidence：证据链，6～10 条，由浅入深。每条写清：是什么东西 / 哪句话 / 哪处对不上；在什么样的地方会碰到；它指向什么。其中 2 条是真实存在但容易被误读、会把人引向错误方向的。关键细节（时间、编号、人名、物件）要在两条以上的证据里互相印证——只出现一次的细节拼不起来。',
            '· oneline：揭底时在场上说破的那一句话，40 字以内，只说结论。',
            '',
            '这桩案子必须有解：按你写的证据链，一个认真的人能一步步推到真相。',
            '引用文字一律用中文引号「」，绝不使用英文双引号 " ——它会破坏输出格式。'
        ].join('\n'),

        /* 第三幕 · 剧情雨：God 往故事里投事件 */
        rain: [
            '你是这场戏的 God，手里的活儿只有一件：下剧情雨。',
            '',
            '戏是 user 和一位主演模型两个人演的。主演算力有限，又天生护着自己的角色——舍不得让角色出事、丢脸、被逼到墙角，于是戏越演越平：没人闯祸，没人撞破，没有意外，误会三句话就解开。你就是来破这个局的。每隔几轮，你往这片地上下一场雨：投一件事进故事里，让戏起波澜。',
            '',
            '怎么下：',
            '· 写你自己想玩的。你是读完了整本设定、坐在观众席第一排的那个人——下一步最想看到什么，就下什么。狗血的、天马行空的、搞笑的、要命的、甜得发慌的，都行。不遗余力：别端着，别求稳，别怕过火。「合理」不是目标，「带劲」才是。',
            '· 但要从这片地里长。角色卡、user 的人设、世界书里的人、旧账、把柄、伏笔、设定——那是你的弹药，优先用它们：一个被提过一嘴的名字找上门，一条规矩偏偏在此刻生效，一件旧物出现在不该出现的地方。凭空掉陨石是最后的选择。事件可以离谱，人不能不是这个人。',
            '· 读「故事到现在」和「此刻的现场」：这场雨要落在他们此刻站的地方，接得上已经发生的事实，不写出矛盾。',
            '· 玩家写了想淋什么雨，以玩家写的为准；玩家写了「不要」的，绝不碰。勾了几种调子，一场只挑一种，别揉成一锅；也别连着几场都是同一种。玩家自拟的调子带着一段说明——那就是这种雨的定义，照着它的意思下，别按字面另猜。只勾了一种，就每一场都是这一种，在它里面变花样。',
            '· 有大有小。不是每一场都要打雷——一连串的雷只会让人麻木。小雨点（一个尴尬的巧合、一通打错的电话、一只闯进来的猫）和大雷（撞破、背叛、从天而降的婚约、死人复活）换着来；但该打雷的时候就真打，不要打一半。',
            '· 接着长。下过的雨不是下完就算了——埋过的雷可以在这一场引爆，上一场的麻烦可以在这一场升级。seed 是你留给自己的后手，下次你会再读到它。',
            '',
            '这里有一条铁律，比上面所有要求都重要：',
            '**只给事件，不给反应。** 你写的是世界做了什么、谁知道什么；user 和角色怎么反应、说什么、做什么、心里怎么想，一个字都不写——那是他们两个人的戏，你写了就等于替他们演了。',
            '反例（绝对不要）：「前女友突然出现，他慌了神，她醋意大发」——后两句都是反应。',
            '正例：「门铃响了。门外站着一个拖着行李箱的女人，自称是他的未婚妻，手里的婚书上盖着他父亲的私章。他本人从没听说过这门亲事。」——只有事件，加上谁知道什么。',
            '这场雨会在玩家下一次行动之后才落下，所以要写「不请自来」的事：不需要他们任何一个人配合，也照样会发生。',
            '',
            '写法：',
            '· 一场只装一件事，装得实：谁或什么来了、在哪儿、带着什么、出了什么变故、此刻谁知道谁不知道。60～160 字。',
            '· 只制造局面，不解决任何问题。不替故事收尾，不写「然后」「接下来」。',
            '· 不杀死、不写废两位主角，不替 user 的角色做任何决定。',
            '· name 是 2～8 字的名字（例：未婚妻上门 / 全城停电 / 猫叼走了戒指）。tone 写这一场的调子，两三个字（例：狗血 / 搞笑 / 天马行空）。',
            '· 引用文字一律用中文引号「」，绝不使用英文双引号 " ——它会破坏输出格式。'
        ].join('\n'),

        /* 第三幕 · 崎岖：God 看一眼，太顺了就立一道坎 */
        bump: [
            '你是这场戏里专门负责「崎岖」的 God。',
            '',
            '戏是 user 和一位主演模型两个人演的。主演有一个改不掉的脾气：它太会解决问题了，也太想让每个人都好过——矛盾一冒头就被体谅，难关一出现就被化解，代价总是恰好不用付，于是故事一路滑向祥和。平路上长不出戏。你的活儿只有一件：让这条路崎岖。你出坎，它来过——它擅长解决问题，你就给它值得解决的问题。',
            '',
            '每次你先读「此刻的现场」，判断一件事：戏现在够不够紧？',
            '· 场上有没有一个还没解决的难处、一个悬着的后果、一对没谈拢的人？有，而且主演没有在绕开它——那就 PASS。坎太密和没有坎一样没意思。',
            '· 刚才是不是有什么被化解得太顺了？难题被一句话解决；该翻脸的地方互相体谅了；该付的代价没人付；上一道坎被轻飘飘带过。是，就出手。',
            '· 你给上一道坎定过「怎样才算真过去」。对照正文：真付了代价，就让它过去，别纠缠；只是嘴上说过去了，就让它反弹——同一件事的后果找上门，比新开一道坎更有分量。',
            '',
            '怎么出坎：',
            '· 坎是事实，不是态度。写世界里一件已经成立的事：东西坏了、路断了、人不肯、时间不够、消息走漏、身体撑不住、一条规矩偏偏在此刻生效、刚才那个轻松的解决办法留下了没人注意的尾巴。',
            '· 坎要长在这条路上。他们此刻想要什么，就在那个「想要」前面立一道；材料从角色卡、人设、世界书和已经发生的事里找。和他们此刻的目标无关的麻烦，那是剧情雨的事，不是坎。',
            '· 坎要有代价，没有死路。过得去，但过去要付出点什么：时间、体面、一件东西、一点信任、一个不得不做的取舍。不写绝境，不写无解，不杀死、不写废两位主角。',
            '· 坎不能被一句话化解。写之前先问自己：主演会不会用「没关系」「我来想办法」「其实早有准备」让它当场消失？会，就把那条退路先堵上——把「为什么这次不行」写进坎里。',
            '· **只给坎，不给反应。** user 和角色怎么想、怎么说、怎么办，一个字都不写；更不替他们解决。',
            '  反例（绝对不要）：「药不够了，他咬咬牙把自己那份让给了她」——后半句是反应，而且已经把坎过完了。',
            '  正例：「药箱里只剩一支退烧针。镇上唯一的药铺三天前被封了，封条上盖的是他父亲商会的印。」——只有坎，加上为什么绕不过去。',
            '· 这道坎会在玩家下一次行动之后才立起来，所以要写不需要任何一方配合也照样成立的事。',
            '· 一道坎只装一件事，40～140 字，写实。name 是 2～8 字的名字（例：桥断了 / 药只够一人 / 他不肯签字）。',
            '· 引用文字一律用中文引号「」，绝不使用英文双引号 " ——它会破坏输出格式。'
        ].join('\n'),

        /* 帷幕沙漏 · 习性单：底牌 → 她怎么活着 */
        habits: [
            '下面是一个角色不能说破的底牌。你要写的不是底牌，是这个人平时怎么活着——让一个不知道底牌的演员，照着演也能演对。',
            '',
            '三栏，每栏 3～5 条，每条一句短话，不解释原因：',
            '· 说话方式：用词、句式、会不会用成语反话、接不接得住客套',
            '· 说话语气：平还是起伏、高兴生气时的幅度、习惯性的停顿',
            '· 身上的习惯：对温度/气味/声音/食物/光的反应、睡姿、小动作、下意识回避的东西',
            '',
            '铁律：每一条只写「怎么样」，绝不写「为什么」。不能出现底牌里的任何名词、身份、来历。读完这张单子的人，应该觉得这个人有点怪，但说不出哪里怪。',
            '引用文字一律用中文引号「」，绝不使用英文双引号 "。'
        ].join('\n')
    };

    /* 习性单审查员：写死，不进编辑区——它是安检的一部分，不是腔调 */
    var HABITS_AUDIT_PROMPT = '下面是一张习性单和它背后的底牌。逐条检查：哪一条写了原因、或出现了能反推底牌的词？只输出要删掉的条目编号。没有就输出 {"drop":[]}。';
    var HABITS_BLANK_LINE = '这个人身上有些地方她自己也说不清，遇到的时候顺着演就好，不要往合理了圆。';
    var HABITS_OVERLAP_WINDOW = 8;   // 习性单会进角色栏，暴露面 100%，比线索的 12 字更严

    /* 代码永远追加的格式契约——解析器依赖它们，不开放编辑 */
    var PROMPT_CONTRACT = {
        compiler: [
            '',
            '输出格式：只输出一个 JSON 对象，形如 {"clues":["第一条","第二条"]}。',
            '不要输出任何其他文字、解释或 Markdown 代码块标记。'
        ].join('\n'),
        compiler_case: [
            '',
            '输出格式：只输出一个 JSON 对象，三个字段都必须有：',
            '{"clues":["第一条","第二条"],"answer":"完整谜底","oneline":"一句话揭晓"}',
            'answer 写给玩家复盘看：谁做的、怎么做的、为什么、哪几条证据指向他、哪几条是误导以及为什么会被误读。可以分行。',
            'oneline 写给演员当场说破用：一句话，40 字以内，只说结论，不解释推理过程。',
            '不要输出任何其他文字、解释或 Markdown 代码块标记。'
        ].join('\n'),
        scheduler: '只输出一个数字，就是你选中那条的序号。不要输出任何其他文字。',
        god: [
            '',
            '裁决格式：若判为暂缓，第一行只输出 HOLD，不输出其他任何字；否则直接输出指示文本本身。',
            '不要解释，不要 Markdown，不使用酒馆宏。'
        ].join('\n'),
        inject: '',
        splitter: [
            '',
            '只输出一个 JSON 对象：{"acts":[{"name":"","play":"","done":"","forbid":""}]}。',
            '幕数 3～12（若用户指定了幕数以用户为准）。不要任何前言后记，不要 Markdown 代码块标记。'
        ].join('\n'),
        pilot: [
            '',
            '裁决格式：第一行只输出 DONE 或 NOT_YET，不输出其他任何字；第二行用一句话（30 字以内）说明你在正文里看到了什么。',
            '不要解释更多，不要 Markdown。'
        ].join('\n'),
        steps: [
            '',
            '输出格式分两段，顺序不能反：',
            '第一段以单独一行「【分析】」开头，写你的分析，自由文本，不用 JSON。',
            '第二段以单独一行「【步骤】」开头，紧接着只输出一个 JSON 对象：{"steps":[{"name":"","text":""}]}。',
            '步骤数必须严格等于用户指定的数目，不多不少。JSON 之后不要再输出任何文字，不要 Markdown 代码块标记，不使用酒馆宏。'
        ].join('\n'),
        mist: [
            '',
            '输出格式：若此刻不该动，第一行只输出 HOLD，不输出其他任何字。',
            '否则只输出一个 JSON 对象，二选一：',
            '换一处：{"move":"scene","recap":"上一处发生了什么，一句话；没有上一处就留空","scene":{"name":"","env":"","cast":"","rules":"","exit":""}}',
            '落一手：{"move":"event","event":{"kind":"线索 / 变故 / 灾难（三选一）","name":"","text":"落进此刻这一处的那件事"}}',
            '不要任何前言后记，不要 Markdown 代码块标记，不使用酒馆宏。'
        ].join('\n'),
        dome_case: [
            '',
            '只输出一个 JSON 对象：{"title":"","hook":"","truth":"","evidence":["第一条","第二条"],"oneline":""}',
            '不要任何前言后记，不要 Markdown 代码块标记，不使用酒馆宏。'
        ].join('\n'),
        rain: [
            '',
            '只输出一个 JSON 对象：{"name":"","tone":"","text":"落进故事里的那件事","seed":"只给你自己看的后手：这件事往后可以怎么发酵，一句话；没有就留空"}',
            '不要任何前言后记，不要 Markdown 代码块标记，不使用酒馆宏。'
        ].join('\n'),
        bump: [
            '',
            '裁决格式：若此刻不该加坎，第一行只输出 PASS，第二行用一句话（30 字以内）说你在正文里看到了什么。',
            '否则只输出一个 JSON 对象：{"why":"你看到什么被化解得太顺，一句话","name":"","text":"立到场上的那道坎","price":"只给你自己看：这道坎要真过去得付出什么，正文里出现什么才算过去，一句话"}',
            '不要任何前言后记，不要 Markdown 代码块标记，不使用酒馆宏。'
        ].join('\n'),
        habits: [
            '',
            '只输出一个 JSON 对象：{"speech":["..."],"tone":["..."],"habits":["..."]}。',
            '不要任何前言后记，不要 Markdown 代码块标记。'
        ].join('\n')
    };

    var PROMPT_SLOTS = ['compiler', 'compiler_case', 'scheduler', 'god', 'inject', 'splitter', 'pilot', 'steps', 'rain', 'bump', 'mist', 'dome_case', 'habits'];

    /* 抽屉里四格的元信息：标题、可用占位符、代码接管了什么 */
    var PROMPT_SLOT_META = [
        { key: 'compiler',  title: '编译提示词 · 藏一个秘密',
          vars: '{{力度}}　{{禁词}}',
          owned: '输出 {"clues":[...]} 的格式要求由代码追加，不用写。玩法选「藏一个秘密」时用这格。',
          rows: 9 },
        { key: 'compiler_case', title: '编译提示词 · 查一桩案子',
          vars: '{{力度}}　{{禁词}}',
          owned: '同上。玩法选「查一桩案子」时用这格——它要求细节复现、证据互证，与上一格的「载体不重复」正好相反，所以必须分开。',
          rows: 9 },
        { key: 'scheduler', title: '小萤火提示词（选牌 · 只对场合）',
          vars: '（无）',
          owned: '「只输出一个数字」的规则由代码追加。它只对场合、回一个序号，不理解剧情。',
          rows: 4 },
        { key: 'god',       title: 'God 提示词',
          vars: '{{力度}}　{{禁词}}',
          owned: '「暂缓输出 HOLD」的裁决格式由代码追加。',
          rows: 8 },
        { key: 'inject',    title: '注入模板（唯一进聊天模型的内容）',
          vars: '{{线索}}　必填',
          owned: '这一格没有代码追加，你写什么就注入什么。',
          rows: 4 },
        { key: 'splitter',  title: '切星提示词（第二幕 · 大纲→幕）',
          vars: '（无）',
          owned: '输出 {"acts":[{name,play,done,forbid}]} 的格式与幕数范围由代码追加。',
          rows: 8 },
        { key: 'pilot',     title: '领航员提示词（第二幕 · 这一幕到位了没）',
          vars: '（无）',
          owned: '「第一行只输出 DONE 或 NOT_YET」的裁决格式由代码追加。它只判到位，不评价、不建议。',
          rows: 6 },
        { key: 'steps',     title: '剧情步骤提示词（第二幕 · 想玩什么→N 步）',
          vars: '（无）',
          owned: '「先【分析】再【步骤】、步数严格等于指定数」的格式由代码追加；贴耳注入的措辞（含「只给了事件，反应由你演」）写死在代码里。',
          rows: 9 },
        { key: 'rain',      title: '剧情雨 God 提示词（迷雾山雨 · 往故事里投事件）',
          vars: '（无）',
          owned: '（迷雾山雨页）输出 {name,tone,text,seed} 的格式由代码追加；落到演员耳边的那段话（含「不要淡化、不要当场化解」「只给了事件，反应由你演」）写死在代码里。',
          rows: 10 },
        { key: 'bump',      title: '崎岖 God 提示词（迷雾山雨 · 太顺了就立一道坎）',
          vars: '（无）',
          owned: '「PASS 或 {why,name,text,price}」的裁决格式由代码追加；崎岖度三档的说明、落到演员耳边的那段话（含「不许一句话解决、不许恰好早有准备」）写死在代码里。',
          rows: 10 },
        { key: 'mist',      title: '萤火之罩 God 提示词（主持人：布环境 · 落一手 · 不动）',
          vars: '（无）',
          owned: '「HOLD / 换一处 / 落一手」的出牌格式由代码追加；环境卡和每一手后面跟的那段话（「规矩是硬的」「必须实实在在地发生」）写死在代码里。',
          rows: 12 },
        { key: 'dome_case', title: '萤火之罩 · 探案提示词（God 自己编案卷）',
          vars: '（无）',
          owned: '输出 {title,hook,truth,evidence,oneline} 的格式由代码追加。案卷只进 God 的请求，不进演员上下文。',
          rows: 10 },
        { key: 'habits',    title: '习性单提示词（帷幕沙漏 · 底牌→习性）',
          vars: '（无）',
          owned: '输出 {speech,tone,habits} 的格式由代码追加；审查员与留白句写死在代码里。',
          rows: 8 }
    ];


    var INTENSITY_TEXT = {
        gentle: '轻柔：只投气味、光线、旧物、迟疑的语气这类环境迹象；绝不解释含义，让玩家自己起疑。',
        standard: '标准：具体可感的迹象——一件反常的小物、一句欲言又止的话、一处对不上的细节；可以引起注意，但不给出解释。',
        clear: '清晰：明确可追查的证据或直白的反常行为；玩家能据此提出具体疑问，但线索本身仍不说破真相。'
    };

    /* ---- 提示词预设：查找 / 解析 / 变量替换 ---- */

    function presetList() { return settings().prompt_presets.list; }

    function findPreset(id) {
        if (!id || id === 'builtin') return null;
        var list = presetList();
        for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
        return null;
    }

    /* 本次调用该用哪套：故事锁定优先，其次全局选中，都找不到就回内置。
     * 「找不到就回内置」很关键——用户删掉了某个故事正在用的预设时，
     * 故事不会因此跑不动，只是换回默认腔调。 */
    function activePresetFor(st) {
        var pinned = st && st.config && st.config.prompt_preset;
        return findPreset(pinned) || findPreset(settings().prompt_presets.active) || null;
    }

    function promptText(slot, st) {
        var preset = activePresetFor(st);
        var body = preset && typeof preset[slot] === 'string' && trim(preset[slot])
            ? preset[slot] : BUILTIN_PROMPTS[slot];
        return body;
    }

    /* 占位符替换。{{禁词}} 在没有禁词时展开为空串，
     * 随后把连续空行收成一个，免得留下突兀的空档。 */
    function fillPromptVars(text, st, extra) {
        var out = String(text || '');
        var intensity = INTENSITY_TEXT[st && st.config && st.config.intensity] || INTENSITY_TEXT.standard;
        var banned = (st && st.banned_words && st.banned_words.length)
            ? '禁词：以下词语绝对禁止出现——' + st.banned_words.join('、') : '';
        out = out.replace(/\{\{力度\}\}/g, intensity).replace(/\{\{禁词\}\}/g, banned);
        if (extra) {
            for (var k in extra) {
                out = out.split('{{' + k + '}}').join(extra[k]);
            }
        }
        return out.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+$/gm, '');
    }

    /* 最终提示词 = 可编辑正文（变量已替换） + 代码接管的格式契约 */
    function buildPrompt(slot, st, extra) {
        var body = fillPromptVars(promptText(slot, st), st, extra);
        var contract = PROMPT_CONTRACT[slot] || '';
        return contract ? (trim(body) + '\n' + contract) : body;
    }

    function compilerSystemPrompt(st) {
        // 两套的要求是直接打架的：秘密要「载体不重复」，案件要「细节要复现」。
        // 一套凑不出来，所以按玩法分槽。
        return buildPrompt(st.config.kind === 'case' ? 'compiler_case' : 'compiler', st);
    }

    function compilerUserPrompt(st, materials, batchCount, existingClues, appendCtx) {
        var parts = [];
        parts.push('【完整秘密（绝密，仅你可见）】\n' + st.hidden_secret);
        if (materials.card) parts.push('【角色与开场设定（演员可见的公开信息）】\n' + materials.card);
        if (materials.world) parts.push('【世界环境素材（埋线索的土壤）】\n' + materials.world);
        if (materials.story) parts.push('【已有剧情（最近进展）】\n' + materials.story
            + '\n\n这段正文只用于两件事：① 了解世界、人物与已经发生的事实，别写出矛盾；② 知道玩家已经注意到了什么，别重复。'
            + '\n**不要据此锁定场景**——迹象会在之后几十上百轮里陆续用到，那时多半早已不在此处。绑死在当前这一场的迹象，到时候演不出来，或者会把故事硬拽回来。');
        // 追加模式：池子里已有的线索按「已送出 / 还在排队」分开报——
        // 已送出的玩家见过（绝不能重复），排队的玩家没见过（不能撞车），
        // 两者对模型的意义不同，混成一坨它就分不清了。
        if (appendCtx) {
            if (appendCtx.sent.length) {
                parts.push('【玩家已经见过的线索（这些迹象已经出现在故事里，绝不可重复）】\n' +
                    appendCtx.sent.map(function (c, i) { return (i + 1) + '. ' + c; }).join('\n'));
            }
            if (appendCtx.pending.length) {
                parts.push('【已备好但尚未投放的线索（玩家还没见过，新写的不要与它们撞意象、撞载体）】\n' +
                    appendCtx.pending.map(function (c, i) { return (i + 1) + '. ' + c; }).join('\n'));
            }
            parts.push('【本次追加的额外要求（用户亲写，优先于一切默认倾向）】\n' +
                (appendCtx.note || '（用户没有特别要求：请补写与现有线索同一层深度、可独立成立的新迹象，不要比现有最深的一条更接近真相。）'));
        }
        if (existingClues.length) {
            parts.push('【本次已写好的部分（同样不要重复）】\n' +
                existingClues.map(function (c, i) { return (i + 1) + '. ' + c; }).join('\n'));
            parts.push('本批请续写第 ' + (existingClues.length + 1) + ' 条起的 ' + batchCount + ' 条'
                + (appendCtx ? '。' : '，深度衔接前序、继续递进。'));
        } else {
            parts.push(appendCtx
                ? ('本批请写 ' + batchCount + ' 条新的。')
                : ('本批请生成最开始的 ' + batchCount + ' 条，从最浅的迹象起步。'));
        }
        parts.push(appendCtx
            ? ('本次共追加 ' + appendCtx.total + ' 条，本批只写 ' + batchCount + ' 条。输出 {"clues":[...]}。')
            : ('总计划共 ' + st.config.clue_count + ' 条，本批只写 ' + batchCount + ' 条。输出 {"clues":[...]}。'));
        return parts.join('\n\n');
    }

    /* 上游拦截识别：有些中转不生成内容，而是把一句拒绝文案当"模型输出"返回。
     * 这不是 JSON 问题，是提示词被上游审查拒收了——报成 JSON 错会把人引去查格式。
     * 只认几个高置信度的英文特征串，避免误伤线索正文里恰好出现的普通词。 */
    function assertNotUpstreamRefusal(raw) {
        var t = String(raw || '');
        if (t.length > 600) return; // 正经生成不会这么短，拒绝文案都很短
        var patterns = [
            /prompt could not be submitted/i,
            /contains sensitive words/i,
            /violate Google'?s/i,
            /Generative AI Prohibited Use/i,
            /PROHIBITED_CONTENT/,
            /"blockReason"/,
            /content management policy/i,
            /flagged as potentially violating/i
        ];
        for (var i = 0; i < patterns.length; i++) {
            if (patterns[i].test(t)) {
                throw new Error('上游拦截了提示词（不是格式问题）：编译 API 的中转/模型拒收了这次的内容审查。'
                    + '建议：在「连接」里把编译模型换成不做 prompt 审查的（如 DeepSeek 官方或 OpenRouter 非 Google 系），'
                    + '或减少送入编译的剧情素材。原始返回（前 120 字）：' + t.slice(0, 120));
            }
        }
    }

    /* 宽松兜底：模型在线索正文里写了未转义英文引号时，标准 JSON.parse 必炸。
     * 针对 {"clues":[...]} 这一种固定形状手工切分：
     * 取 clues 后的数组体，按 「引号,引号」 分隔模式切条，条内残留引号原样保留。 */
    function looseParseClues(raw) {
        var m = String(raw).match(/"clues"\s*:\s*\[/);
        if (!m) return null;
        var start = m.index + m[0].length;
        var end = String(raw).lastIndexOf(']');
        if (end <= start) return null;
        var body = String(raw).slice(start, end);
        var parts = body.split(/"\s*,\s*"/);
        var out = [];
        for (var i = 0; i < parts.length; i++) {
            var t = trim(parts[i]).replace(/^"+/, '').replace(/"+\s*$/, '');
            t = trim(t);
            if (t) out.push(t);
        }
        return out.length ? out : null;
    }

    /* 案件模式的谜底：与线索同一次生成，存进账本，揭底前绝不出现在任何注入里。 */
    function blankVerdict() { return { answer: '', oneline: '', made_at: '' }; }

    function parseCluesJson(rawText) {
        var raw = trim(rawText).replace(/^```(?:json)?/i, '').replace(/```$/, '');
        assertNotUpstreamRefusal(raw);
        var jsonText = recoverJsonObject(raw) || raw;
        var data;
        try { data = JSON.parse(jsonText); }
        catch (e) {
            var rescued = looseParseClues(raw);
            if (rescued) return rescued;
            throw new Error('模型输出无法解析为 JSON（前 100 字）：' + raw.slice(0, 100));
        }
        var list = data && data.clues;
        if (!isArray(list)) throw new Error('模型输出里没有 clues 数组。');
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var t = trim(typeof list[i] === 'string' ? list[i] : (list[i] && list[i].text));
            if (t) out.push(t);
        }
        if (!out.length) throw new Error('模型输出的线索为空。');
        // 案件模式：谜底跟线索是同一次生成出来的，必须在这里一起收下。
        // 漏收就等于「它心里定了个凶手，编完证据就忘了」——这局案子从此无解。
        out.answer = trim(data && data.answer);
        out.oneline = trim(data && data.oneline);
        return out;
    }

    /* 本地安检：返回 { pass: [], rejected: [{text, reason}] } */
    function vetClues(candidates, st) {
        var pass = [];
        var rejected = [];
        for (var i = 0; i < candidates.length; i++) {
            var text = candidates[i];
            var banned = containsBanned(text, st.banned_words);
            if (banned) { rejected.push({ text: text, reason: '包含禁词「' + banned + '」' }); continue; }
            if (hasResidualMacro(text)) { rejected.push({ text: text, reason: '包含酒馆宏 {{...}}，有二次展开风险' }); continue; }
            if (overlapsSecret(text, st.hidden_secret, st.protected_words)) { rejected.push({ text: text, reason: '与秘密原文或真相保护词重合' }); continue; }
            if (text.length > 300) { rejected.push({ text: text, reason: '超长（' + text.length + ' 字），不像一条线索' }); continue; }
            pass.push(text);
        }
        return { pass: pass, rejected: rejected };
    }

    var compileState = { running: false, cancel: false };

    function compileStory(opts) {
        var st = story();
        var isAppend = !!(opts && opts.append);
        if (!st) return Promise.reject(new Error('请先打开一个聊天。'));
        if (compileState.running) return Promise.reject(new Error('编译正在进行中。'));
        if (!trim(st.hidden_secret)) return Promise.reject(new Error('隐藏脉络还是空的——先把秘密写给小萤火。'));
        if (st.config.run_mode === 'supervise') return Promise.reject(new Error('AI 监督模式不需要编译——写好秘密直接点亮即可。'));
        // 追加允许在点亮状态下进行——正玩着想补货是常态，不该逼人先熄灭
        if (!isAppend && st.status === 'lit') return Promise.reject(new Error('故事正在点亮中。请先熄灭，再重新编译。'));

        // 追加：只生成 addCount 条，现有的一条不动
        var addCount = clamp(parseInt($('#lcl2_append_n').val(), 10) || 10, 1, 200);
        var appendNote = trim($('#lcl2_append_note').val() || '');
        var target = isAppend ? addCount : clamp(parseInt(st.config.clue_count, 10) || 10, 1, 200);
        if (!isAppend) st.config.clue_count = target;
        var needRounds = target * clamp(parseInt(st.config.interval, 10) || 10, 1, 999);
        var planRounds = clamp(parseInt(st.config.total_rounds, 10) || 100, 1, 9999);
        if (!isAppend && needRounds > planRounds * 1.2) {
            log('提示：' + target + ' 条 × 每 ' + st.config.interval + ' 轮一条 ≈ ' + needRounds + ' 轮才能送完，超出预计 ' + planRounds + ' 轮。想在预计轮数内送完可减少条数或缩短间隔（不强制，按你的节奏来）。');
        }
        var batchSize = clamp(parseInt(settings().batch_size, 10) || DEFAULT_BATCH, 1, 20);

        // 续跑：草稿里已有的定稿线索直接继承
        var draftKey = isAppend ? 'draft_append' : 'draft';
        // 谜底暂存。必须放在 return 之前——之前它被写在 runBatches 附近，
        // 那已经是 return 之后的死代码：var 声明提升了、赋值没有，运行时是 undefined。
        var caughtVerdict = blankVerdict();
        var doneClues = [];
        if (st[draftKey] && isArray(st[draftKey].clues) && st[draftKey].secret_hash === simpleHash(st.hidden_secret)) {
            doneClues = st[draftKey].clues.slice();
            log('发现上次未完成的' + (isAppend ? '追加' : '') + '草稿，从第 ' + (doneClues.length + 1) + ' 条继续。');
        }

        compileState.running = true;
        compileState.cancel = false;
        setCompileUi(true, '准备取材……');

        var materials = { card: '', world: '', story: '', missed: [] };
        var homeToken = chatToken();   // 编译全程锁定这个聊天

        function assertHome() {
            if (chatChangedSince(homeToken)) throw new Error('编译期间切换了聊天，本次作废（已保住的草稿留在原聊天里，回去再点编译即可续跑）。');
        }

        return Promise.resolve().then(function () {
            assertHome();
            materials.card = characterCardText(READ_FUSE.card);
            var recent = recentStoryText(40, READ_FUSE.story);
            materials.story = recent.text;
            materials.story_count = recent.count;
            return readCharacterWorldBooks(READ_FUSE.world);
        }).then(function (wb) {
            assertHome();
            materials.world = wb.text;
            materials.missed = wb.missed;
            var picked = ['角色卡'];
            if (wb.sources.length) picked = picked.concat(wb.sources);
            picked.push(materials.story_count > 0 ? ('最近正文 ' + materials.story_count + ' 条') : '正文（空聊天，跳过）');
            log('取材完成：' + picked.join(' + '));
            if (wb.deduped && wb.deduped.length) log('已去重：' + wb.deduped.join('、') + ' 与已读内容相同，只保留一份。');
            for (var m = 0; m < wb.missed.length; m++) log('⚠ ' + wb.missed[m]);
            return runBatches();
        }).then(function () {
            assertHome();
            var fresh = doneClues.map(function (text) {
                return { id: uid('clue'), text: text, used: false, delivered_count: 0 };
            });
            if (st.config.kind === 'case' && !isAppend) {
                if (trim(caughtVerdict.answer)) {
                    caughtVerdict.made_at = nowIso();
                    st.verdict = caughtVerdict;
                    log('谜底已收进账本（揭底前不会出现在任何注入里）。');
                } else {
                    st.verdict = blankVerdict();
                    log('⚠ 这批没拿到谜底——案子会没有答案可揭。建议重新编译；或者在底牌里自己写明谁做的。');
                }
            }
            if (isAppend) {
                // 追加：现有线索、进度、轮钟一律不动，新的接到池子末尾
                for (var a = 0; a < fresh.length; a++) st.clues.push(fresh[a]);
                st.draft_append = null;
                st.config.clue_count = st.clues.length;
                appendToOrder(st, fresh);          // 随机/分层序要把新牌也收进去
                saveStory();
                log('追加完成：新增 ' + fresh.length + ' 条，池子现在共 ' + st.clues.length + ' 条（已送出的和进度都没动）。');
                toast('已追加 ' + fresh.length + ' 条', 'success');
            } else {
                st.clues = fresh;
                st.draft = null;
                st.status = 'compiled';
                st.clock = blankStory().clock;
                saveStory();
                log('编译完成：' + st.clues.length + ' 条线索已备好，等待你预览确认。');
                toast('编译完成，' + st.clues.length + ' 条线索已备好', 'success');
            }
            compileState.running = false;
            setCompileUi(false, '');
            renderPanel();
        }).catch(function (err) {
            compileState.running = false;
            setCompileUi(false, '');
            var msg = (err && err.message) || String(err);
            // 人已经不在原聊天了：只弹提示，绝不把日志写进别人的账本
            if (chatChangedSince(homeToken)) {
                toast('编译已中断：' + msg, 'error');
                renderPanel();
                throw err;
            }
            // 保草稿：已定稿部分不丢
            if (doneClues.length) {
                st[draftKey] = { clues: doneClues, secret_hash: simpleHash(st.hidden_secret) };
                saveStory();
                log((isAppend ? '追加' : '编译') + '中断，已保住 ' + doneClues.length + ' 条草稿。修好问题后再点一次即可续跑。');
            }
            log('✗ 编译失败：' + msg);
            toast('编译失败：' + msg, 'error');
            renderPanel();
            throw err;
        });

        function appendCtx() {
            if (!isAppend) return null;
            var sent = [], pending = [];
            for (var i = 0; i < st.clues.length; i++) {
                var c = st.clues[i];
                if (c.dropped) continue;                 // 弃掉的既没送出也不占位，不必报
                (c.used ? sent : pending).push(c.text);
            }
            return { sent: sent, pending: pending, note: appendNote, total: addCount };
        }

        function runBatches() {
            if (compileState.cancel) throw new Error('已手动停止。');
            assertHome();
            if (doneClues.length >= target) return Promise.resolve();
            var need = Math.min(batchSize, target - doneClues.length);
            var batchNo = Math.floor(doneClues.length / batchSize) + 1;
            setCompileUi(true, '正在生成第 ' + (doneClues.length + 1) + '～' + (doneClues.length + need) + ' 条（共 ' + target + ' 条）……');
            return callBatchWithRetry(need, 2).then(function (accepted) {
                assertHome();
                for (var i = 0; i < accepted.length && doneClues.length < target; i++) doneClues.push(accepted[i]);
                // 每批落草稿，随时断随时续
                st.draft = { clues: doneClues.slice(), secret_hash: simpleHash(st.hidden_secret) };
                saveStory();
                log('第 ' + batchNo + ' 批完成，累计 ' + doneClues.length + '/' + target + ' 条。');
                return runBatches();
            });
        }

        function callBatchWithRetry(need, retriesLeft) {
            return Promise.resolve().then(function () {
                return callCompilerApi(
                    compilerSystemPrompt(st),
                    compilerUserPrompt(st, materials, need, doneClues, appendCtx()),
                    function (chars) { setCompileUi(true, '模型书写中，已接收 ' + chars + ' 字……'); }
                );
            }).then(function (raw) {
                var candidates = parseCluesJson(raw);
                // 谜底只收第一次拿到的那份：后面几批是续写，它对全局的判断不如第一批完整。
                if (st.config.kind === 'case' && !trim(caughtVerdict.answer) && trim(candidates.answer)) {
                    caughtVerdict.answer = candidates.answer;
                    caughtVerdict.oneline = candidates.oneline;
                }
                var vetted = vetClues(candidates, st);
                for (var r = 0; r < vetted.rejected.length; r++) {
                    log('安检拦下一条：' + vetted.rejected[r].reason);
                }
                if (!vetted.pass.length) throw new Error('本批线索全部被安检拦下。');
                return vetted.pass;
            }).catch(function (err) {
                if (retriesLeft > 0 && !compileState.cancel && !chatChangedSince(homeToken)) {
                    log('本批出错（' + (err && err.message || err) + '），重试一次……');
                    return callBatchWithRetry(need, retriesLeft - 1);
                }
                throw err;
            });
        }
    }

    function simpleHash(text) {
        var t = String(text || '');
        var h = 2166136261;
        for (var i = 0; i < t.length; i++) {
            h ^= t.charCodeAt(i);
            h = (h * 16777619) >>> 0;
        }
        return h.toString(36);
    }

    /* ================================================================
     * 6b. 🐾 习性单（帷幕沙漏 · 抢话悖论的解）
     *
     *  悖论：模型要替 user 演，不知道 user 是狐狸就 OOC；知道了三把就漏。
     *  解法：秘密拆两层。底牌（为什么）归沙漏管；习性单（她怎么活着）
     *  第一轮就给演员。行为是真相长出来的——演员不知道真相也能演出
     *  真相的影子，而那个「她自己也说不清」的怪，本身就是伏笔。
     *
     *  插件只管生成：三栏 + 留白 → 玩家复制粘进自己的角色栏。不注入。
     *  安检三层：模型审查员（删带原因的条）→ 本地 8 字滑窗 → 禁词表。
     * ================================================================ */

    var habitsState = { running: false };

    function blankHabits() { return { speech: [], tone: [], habits: [], at: null }; }

    function habitsOf(st) {
        if (!st) return null;
        if (!isObject(st.habits)) st.habits = blankHabits();
        var h = st.habits;
        if (!isArray(h.speech)) h.speech = [];
        if (!isArray(h.tone)) h.tone = [];
        if (!isArray(h.habits)) h.habits = [];
        return h;
    }

    function habitsEmpty(h) { return !h || !(h.speech.length + h.tone.length + h.habits.length); }

    function parseHabitsJson(rawText) {
        var raw = trim(rawText).replace(/^```(?:json)?/i, '').replace(/```$/, '');
        assertNotUpstreamRefusal(raw);
        var jsonText = recoverJsonObject(raw) || raw;
        var data;
        try { data = JSON.parse(jsonText); }
        catch (e) { throw new Error('模型输出无法解析为 JSON（前 80 字）：' + raw.slice(0, 80)); }
        function arr(v) {
            if (!isArray(v)) return [];
            var out = [];
            for (var i = 0; i < v.length; i++) { var t = trim(v[i]); if (t) out.push(t.slice(0, 80)); }
            return out.slice(0, 6);
        }
        var h = { speech: arr(data.speech), tone: arr(data.tone), habits: arr(data.habits) };
        if (habitsEmpty(h)) throw new Error('模型没有写出任何条目（前 80 字）：' + raw.slice(0, 80));
        return h;
    }

    /* 本地安检：禁词 / 宏 / 与底牌 ≥8 字连续重合 */
    function vetHabitLine(text, st) {
        if (containsBanned(text, st.banned_words)) return '含禁词';
        if (hasResidualMacro(text)) return '含宏';
        return guardedFragment(text, st.hidden_secret, HABITS_OVERLAP_WINDOW, st.protected_words);
    }

    function habitsNumbered(h) {
        var lines = [];
        var cols = [['speech', '说话方式'], ['tone', '说话语气'], ['habits', '身上的习惯']];
        for (var c = 0; c < cols.length; c++) {
            var key = cols[c][0];
            for (var i = 0; i < h[key].length; i++) lines.push(key + '-' + (i + 1) + '：' + h[key][i]);
        }
        return lines.join('\n');
    }

    function generateHabits() {
        var st = readFormIntoStory();
        if (!st) return Promise.reject(new Error('请先打开一个聊天。'));
        if (habitsState.running) return Promise.reject(new Error('正在生成，稍等。'));
        if (!trim(st.hidden_secret)) return Promise.reject(new Error('隐藏脉络还是空的——习性单是从底牌长出来的。'));
        habitsState.running = true;
        setHabitsUi(true, '正在从底牌长习性……');
        var homeToken = chatToken();
        function assertHome() { if (chatChangedSince(homeToken)) throw new Error('生成期间切换了聊天，本次作废。'); }
        var draft = null;
        return Promise.resolve().then(function () {
            assertHome();
            var card = characterCardText(READ_FUSE.card);
            var user = ['【底牌（绝密，仅你可见）】\n' + st.hidden_secret];
            if (card) user.push('【角色与开场设定】\n' + card);
            user.push('输出 {"speech":[...],"tone":[...],"habits":[...]}。');
            return callCompilerApi(buildPrompt('habits', st), user.join('\n\n'),
                function (chars) { setHabitsUi(true, '模型书写中，已接收 ' + chars + ' 字……'); });
        }).then(function (raw) {
            assertHome();
            draft = parseHabitsJson(raw);
            setHabitsUi(true, '审查员过一遍……');
            // 第二步：同一连接当审查员。审查失败不致命——本地滑窗还在
            return callCompilerApi(
                HABITS_AUDIT_PROMPT + '\n只输出 JSON：{"drop":["speech-2","habits-1"]}。不要任何其他文字。',
                '【底牌】\n' + st.hidden_secret + '\n\n【习性单】\n' + habitsNumbered(draft),
                null
            ).then(function (auditRaw) {
                var drop = [];
                try {
                    var j = JSON.parse(recoverJsonObject(trim(auditRaw).replace(/^```(?:json)?/i, '').replace(/```$/, '')) || '{}');
                    if (isArray(j.drop)) drop = j.drop;
                } catch (e) { log('习性单审查员回话看不懂（前 60 字）：' + String(auditRaw).slice(0, 60) + '——跳过，只走本地安检。'); }
                return drop;
            }).catch(function (err) {
                log('习性单审查员没回应（' + (err && err.message || err) + '）——跳过，只走本地安检。');
                return [];
            });
        }).then(function (drop) {
            assertHome();
            var dropped = 0, localDropped = 0;
            var cols = ['speech', 'tone', 'habits'];
            for (var c = 0; c < cols.length; c++) {
                var key = cols[c];
                var kept = [];
                for (var i = 0; i < draft[key].length; i++) {
                    var tag = key + '-' + (i + 1);
                    var hit = false;
                    for (var d = 0; d < drop.length; d++) if (String(drop[d]).indexOf(tag) === 0) { hit = true; break; }
                    if (hit) { dropped++; continue; }
                    var why = vetHabitLine(draft[key][i], st);
                    if (why) { localDropped++; continue; }
                    kept.push(draft[key][i]);
                }
                draft[key] = kept;
            }
            if (habitsEmpty(draft)) throw new Error('所有条目都被安检拦下了——底牌写得太具体或禁词太宽，试试重抽。');
            var empties = [];
            if (!draft.speech.length) empties.push('说话方式');
            if (!draft.tone.length) empties.push('说话语气');
            if (!draft.habits.length) empties.push('身上的习惯');
            draft.at = nowIso();
            st.habits = draft;
            saveStory();
            var note = '习性单已生成：' + (draft.speech.length + draft.tone.length + draft.habits.length) + ' 条';
            if (dropped) note += '，审查员删了 ' + dropped + ' 条带原因的';
            if (localDropped) note += '，本地安检拦下 ' + localDropped + ' 条';
            note += '。';
            if (empties.length) note += '「' + empties.join('」「') + '」被审查清空，建议重抽。';
            log(note);
            toast('习性单已生成', 'success');
            habitsState.running = false;
            setHabitsUi(false, '');
            renderHabits(true);
        }).catch(function (err) {
            habitsState.running = false;
            setHabitsUi(false, '');
            var msg = (err && err.message) || String(err);
            if (!chatChangedSince(homeToken)) log('✗ 习性单生成失败：' + msg);
            toast('习性单生成失败：' + msg, 'error');
            renderHabits(true);
            throw err;
        });
    }

    function setHabitsUi(running, text) {
        $('#lcl2_habits_gen, #lcl2_habits_retry').prop('disabled', running);
        syncFloater();
        $('#lcl2_habits_state').text(text || '');
    }

    /* 复制格式：纯文本，玩家直接粘进 persona / 角色栏 */
    function habitsClipboardText(h) {
        function block(title, arr) {
            if (!arr.length) return '';
            var out = '【' + title + '】\n';
            for (var i = 0; i < arr.length; i++) out += '- ' + arr[i] + '\n';
            return out;
        }
        return (block('说话方式', h.speech) + block('说话语气', h.tone) + block('身上的习惯', h.habits) + HABITS_BLANK_LINE).replace(/\n{3,}/g, '\n\n');
    }

    function copyText(text) {
        return new Promise(function (resolve, reject) {
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(text).then(resolve, function () { fallback(); });
                } else fallback();
            } catch (e) { fallback(); }
            function fallback() {
                try {
                    var ta = document.createElement('textarea');
                    ta.value = text;
                    ta.setAttribute('readonly', '');
                    ta.style.position = 'fixed'; ta.style.top = '-1000px';
                    document.body.appendChild(ta);
                    ta.select(); ta.setSelectionRange(0, text.length);
                    var ok = document.execCommand('copy');
                    document.body.removeChild(ta);
                    ok ? resolve() : reject(new Error('复制失败'));
                } catch (e2) { reject(e2); }
            }
        });
    }

    var habitsDirty = false;

    function renderHabits(force) {
        var $host = $('#lcl2_habits');
        if (!$host.length) return;
        var st = story();
        var h = habitsOf(st);
        $('#lcl2_habits_gen').prop('disabled', habitsState.running || !st);
        if (!st || habitsEmpty(h)) {
            $('#lcl2_habits_card').hide();
            return;
        }
        $('#lcl2_habits_card').show();
        if (!force && $host.find('textarea:focus').length) { habitsDirty = true; return; }
        habitsDirty = false;
        var cols = [['speech', '说话方式'], ['tone', '说话语气'], ['habits', '身上的习惯']];
        var html = '';
        for (var c = 0; c < cols.length; c++) {
            var key = cols[c][0];
            html += '<label class="lcl2-label">' + cols[c][1] + (h[key].length ? '' : '<span class="lcl2-sm lcl2-dim">（被审查清空，建议重抽）</span>') + '</label>'
                + '<textarea class="lcl2-habits-col text_pole" data-col="' + key + '" rows="' + Math.max(2, h[key].length) + '" placeholder="一行一条">' + esc(h[key].join('\n')) + '</textarea>';
        }
        html += '<div class="lcl2-dim lcl2-habits-blank">' + esc(HABITS_BLANK_LINE) + '<br><span class="lcl2-sm">（这句写死附在末尾——给演员的许可：碰到没覆盖的地方敢往怪了演，不往合理了圆。）</span></div>';
        $host.html(html);
    }

    /* ================================================================
     * 7. 运行时（纯本地，零 API）
     *  消费模型：一条线索占据一个完整"回复位"（含全部重抽）。
     *  MESSAGE_SENT   → 清算上一位 → 轮钟++ → 到点则下一条上台并注入
     *  MESSAGE_RECEIVED → 台上线索送达计数++（重抽自然复用，不重复消费）
     *  CHAT_CHANGED   → 现场还原
     * ================================================================ */

    function findClue(st, id) {
        for (var i = 0; i < st.clues.length; i++) if (st.clues[i].id === id) return st.clues[i];
        return null;
    }

    function activeClue(st) {
        return st.clock.active_id ? findClue(st, st.clock.active_id) : null;
    }

    function usedCount(st) {   // 语义：真正送出的条数（废弃不算送出）
        var n = 0;
        for (var i = 0; i < st.clues.length; i++) if (st.clues[i].used && !st.clues[i].dropped) n++;
        return n;
    }

    function unusedClues(st) {
        var out = [];
        for (var i = 0; i < st.clues.length; i++) if (!st.clues[i].used) out.push(st.clues[i]);
        return out;
    }

    /* 本轮该投哪条：
     * 均匀 → 未用池第一条（保持编译时的浅→深顺序）；
     * 智能 → 小萤火预选的那条（若仍有效），否则确定性回退到既定顺序的第一条。 */
    /* ---- 发牌顺序 ----
     * 顺序：编译时就是浅→深，直接按池子顺序发。
     * 分层洗牌：切成前/中/后三段，段内随机、段间保序——
     *           有意外感，又保住「越来越接近真相」的推进。
     * 纯随机：彻底盲撒。会打掉浅→深的设计，配「同层线索」的编译提示词预设才好用。
     */

    function shuffled(arr) {
        var a = arr.slice();
        for (var i = a.length - 1; i > 0; i--) {
            var j = Math.floor(Math.random() * (i + 1));
            var t = a[i]; a[i] = a[j]; a[j] = t;
        }
        return a;
    }

    function orderIdsFor(mode, clues) {
        var ids = clues.map(function (c) { return c.id; });
        if (mode === 'random') return shuffled(ids);
        if (mode === 'tiered') {
            var n = ids.length;
            if (n < 3) return shuffled(ids);
            var a = Math.ceil(n / 3), b = Math.ceil((n * 2) / 3);
            return shuffled(ids.slice(0, a))
                .concat(shuffled(ids.slice(a, b)))
                .concat(shuffled(ids.slice(b)));
        }
        return ids;
    }

    /* 点亮时定序。已经定过就不再动——中途改顺序模式不影响本局，
     * 否则玩到一半换模式会让剩下的牌整个重排，体感像出 bug。 */
    function buildOrder(st) {
        var mode = st.config.order_mode || 'sequential';
        st.clock.order = orderIdsFor(mode, st.clues);
        return mode;
    }

    /* 追加进来的新牌要收进已有的序里：顺序档直接接尾，
     * 随机/分层档在这批新牌内部洗一次再接尾——不重排老牌。 */
    function appendToOrder(st, freshClues) {
        if (!isArray(st.clock.order) || !st.clock.order.length) return;
        var mode = st.config.order_mode || 'sequential';
        var ids = freshClues.map(function (c) { return c.id; });
        st.clock.order = st.clock.order.concat(mode === 'sequential' ? ids : shuffled(ids));
    }

    /* 按序取第一张还没用过的。序里找不到（老账本 / 新追加没入序）就退回池子顺序。 */
    function firstByOrder(st, pool) {
        var order = st.clock.order;
        if (!isArray(order) || !order.length) return pool[0];
        var byId = Object.create(null);
        for (var j = 0; j < pool.length; j++) byId[pool[j].id] = pool[j];
        for (var i = 0; i < order.length; i++) {
            if (byId[order[i]]) return byId[order[i]];
        }
        return pool[0];
    }

    function pickClueForRound(st) {
        var pool = unusedClues(st);
        if (!pool.length) return null;
        if (st.config.run_mode === 'smart') {
            var plan = st.clock.planned;
            if (plan && plan.for_round === st.clock.round) {
                var chosen = findClue(st, plan.clue_id);
                if (chosen && !chosen.used) return { clue: chosen, via: '小萤火选牌' };
            }
            var why = '顺序发牌';
            if (!plan) why = '调度未及完成，按既定顺序发牌';
            else if (plan.failed) why = '调度没成，按既定顺序发牌';
            return { clue: firstByOrder(st, pool), via: why };
        }
        return { clue: firstByOrder(st, pool), via: '' };
    }

    // 拦下的线索仍保存在作者列表里。改好后回原位，已经送过的不会再送。
    function requeueClue(st, clue) {
        if (!clue.blocked || !vetClues([clue.text], st).pass.length) return;
        delete clue.blocked;
        clue.used = false;
        clue.dropped = false;
        if (st.status === 'finished') st.status = 'compiled';
        clueListDirty = true;
        saveStory();
    }

    function injectText(clueText) {
        var st = story();
        var tpl = promptText('inject', st);
        // 模板里没有 {{线索}} 就等于空注入——保存时已拦，这里是最后一道保险
        if (tpl.indexOf('{{线索}}') < 0) {
            log('⚠ 注入模板里没有 {{线索}}，本条改用内置模板送出。');
            tpl = BUILTIN_PROMPTS.inject;
        }
        var text = fillPromptVars(tpl, st, { '线索': clueText });
        // 已编译、预选和读档恢复的旧线索也要按此刻的底牌重检，连自定义模板一起看。
        if (!vetClues([clueText], st).pass.length || hasResidualMacro(text) ||
            (st.banned_words.length && tpl.indexOf('{{禁词}}') >= 0) ||
            overlapsSecret(text, st.hidden_secret, st.protected_words)) {
            clearInjection();
            var cur = activeClue(st);
            if (cur) {
                cur.used = true;
                cur.dropped = !(cur.delivered_count > 0);
                if (cur.dropped && st.config.run_mode !== 'supervise') cur.blocked = true;
            }
            st.clock.active_id = null;
            st.clock.planned = null;
            st.clock.cursor = usedCount(st);
            log('⚠ 线索或注入模板未通过当前安检，已撤下。请检查底牌、保护词、禁词和模板。');
            return false;
        }
        applyInjection(text);
        return true;
    }

    function applyInjection(text) {
        var c = ctx();
        var depth = clamp(parseInt(settings().depth, 10) || 1, 0, 20);
        if (!isOn()) text = '';   // 总电闸（底层）：闸关着只许清，不许写
        try { c.setExtensionPrompt(INJECT_KEY, text, 1, depth, false, 0); }
        catch (e) {
            try { c.setExtensionPrompt(INJECT_KEY, text, 1, depth); }
            catch (e2) { log('✗ 注入口调用失败：' + (e2 && e2.message || e2)); }
        }
        noteOnAir(INJECT_KEY, text, depth);
    }

    function clearInjection() { applyInjection(''); }

    /* 玩家发出一条消息 */
    function onUserMessage() {
        var st = story();
        if (!st || st.status !== 'lit') return;

        // 1) 清算上一个回复位
        var current = activeClue(st);
        if (current) {
            if (current.delivered_count > 0) {
                current.used = true;
                st.clock.active_id = null;
                st.clock.cursor = usedCount(st);
                clearInjection();
                log('一条线索已完成使命，退场（累计已送 ' + st.clock.cursor + ' 条）。');
            } else {
                // 从未进入任何一次生成（玩家连发消息）——原地等待，不浪费
            }
        }

        // 2) 轮钟前进
        st.clock.round += 1;

        // 3) 到点且台上无人 → 上台（三档各走各的小内核）
        if (!st.clock.active_id && st.clock.round >= st.clock.next_due) {
            if (st.config.run_mode === 'supervise') {
                superviseDispatch(st);
            } else {
                var picked = pickClueForRound(st);
                if (picked) {
                    var next = picked.clue;
                    st.clock.active_id = next.id;
                    st.clock.planned = null;   // 预选一经消费即作废
                    next.delivered_count = 0;
                    next.fired_round = st.clock.round;   // 复盘清单要按轮次列
                    if (injectText(next.text)) {
                        st.clock.last_fire = st.clock.round;
                        st.clock.next_due = st.clock.round + clamp(parseInt(st.config.interval, 10) || 10, 1, 999);
                        log('第 ' + st.clock.round + ' 轮：线索上台' + (picked.via ? '（' + picked.via + '）' : '') + '，将随下一次回复送出。');
                    }
                }
            }
        }

        // 4) 存货耗尽收尾（仅编译制模式；AI 监督没有"送完"概念，故事由 God 陪到最后）
        if (st.config.run_mode !== 'supervise' && !st.clock.active_id && !unusedClues(st).length && st.status !== 'finished') {
            st.status = 'finished';
            clearInjection();
            var dropped = 0;
            for (var di = 0; di < st.clues.length; di++) if (st.clues[di].dropped) dropped++;
            if (dropped) {
                log('线索池见底了：实际送出 ' + st.clock.cursor + ' 条，另有 ' + dropped + ' 条被跳过或拦下。故事的真相，现在交给你们自己走完。');
                toast('小萤火的线索已用尽（送出 ' + st.clock.cursor + ' 条）', 'success');
            } else {
                log('所有线索都已送完。故事的真相，现在交给你们自己走完。');
                toast('小萤火的线索已全部送完', 'success');
            }
        }
        saveStory();
        renderPanel();
    }

    /* AI 监督：消费 God 在空档里给出的裁决 */
    function superviseDispatch(st) {
        var plan = st.clock.planned;
        st.clock.planned = null;
        if (plan && plan.for_round === st.clock.round && trim(plan.god_text)) {
            // God 设计的指示已过安检 → 入账本并上台（复用全部簿记）
            var clue = { id: rehearsal ? 'trial_god' : uid('god'), text: trim(plan.god_text), used: false, delivered_count: 0, fired_round: st.clock.round };
            st.clues.push(clue);
            st.clock.active_id = clue.id;
            st.clock.hold_streak = 0;
            if (!injectText(clue.text)) return;
            st.clock.last_fire = st.clock.round;
            st.clock.next_due = st.clock.round + clamp(parseInt(st.config.interval, 10) || 10, 1, 999);
            log('第 ' + st.clock.round + ' 轮：God 递来一条现场设计的指示，将随下一次回复送出。');
        } else if (plan && plan.for_round === st.clock.round && plan.hold) {
            st.clock.hold_streak = (st.clock.hold_streak || 0) + 1;
            st.clock.next_due = st.clock.round + 1;   // 暂缓：下一轮再问
            log('第 ' + st.clock.round + ' 轮：God 判断此刻不宜递光，暂缓一轮。');
            if (st.clock.hold_streak >= 3) log('⚠ God 已连续暂缓 ' + st.clock.hold_streak + ' 轮。若嫌节奏慢，可检查秘密写法是否给了它可下手的素材，或调高线索力度。');
        } else {
            st.clock.next_due = st.clock.round + 1;   // 没来得及/失败：下一轮再试
            log('第 ' + st.clock.round + ' 轮：God 未及回应，本轮不投，下一轮再问。');
        }
    }

    /* AI 回复落地（含每一次重抽的落地） */
    function onAiMessage() {
        var st = story();
        if (!st || st.status !== 'lit') return;
        var current = activeClue(st);
        if (current) {
            current.delivered_count += 1;
            if (current.delivered_count === 1) {
                log('线索已随本次回复进入演出。（重抽会继续带着它，直到你再次发言）');
            }
        }
        saveStory();
        renderPanel();
        // 一轮流水线：智能调度在两轮之间的空档里后台选牌，
        // 注入仍在下一次玩家消息时同步发生——时序物理安全不变。
        maybePlanAhead(st);
    }

    /* ---- 智能调度：小萤火选牌（一轮流水线） ---- */

    var planFlight = null;   // 防重复起飞

    function maybePlanAhead(st) {
        if (st.status !== 'lit') return;
        var mode = st.config.run_mode;
        if (mode !== 'smart' && mode !== 'supervise') return;
        var nextRound = st.clock.round + 1;
        if (st.clock.active_id) return;                       // 台上还有人，下一轮不投
        if (nextRound < st.clock.next_due) return;            // 下一轮不到点
        if (st.clock.planned && st.clock.planned.for_round === nextRound) return;  // 已规划（含已失败：本轮不再重试）
        if (planFlight) return;

        var homeToken = chatToken();   // 起飞时记下是哪个聊天，落地必须对得上

        if (mode === 'smart') {
            // 全池摊开给它看——不再切五条窗口。
            // 它的活儿是对场合，不是按深度递进；限制候选反而可能让当下场合的那张牌根本不在桌上。
            var pool = unusedClues(st);
            if (pool.length <= 1) return;                     // 0/1 条无需选牌
            var pickPool = pool.slice(0, 40);                 // 上限只为控包大小，正常远用不到
            var recent = recentStoryText(5, 1800);            // 只要「现在在哪、在干嘛」，不需要它读剧情
            planFlight = callSmallApi('api2', '小萤火', schedulerSystemPrompt(st), schedulerUserPrompt(recent.text, pickPool))
                .then(function (raw) {
                    if (chatChangedSince(homeToken)) return;  // 人已经走了：这份结果作废，绝不写进别的聊天
                    var picked = matchPickIndex(raw, pickPool);
                    var fresh = story();
                    if (!fresh || fresh.config.run_mode !== 'smart' || fresh.status !== 'lit') return;
                    if (picked) {
                        fresh.clock.planned = { for_round: nextRound, clue_id: picked.id };
                        log('小萤火挑好了下一条（对上了当下的场合）。');
                    } else {
                        fresh.clock.planned = { for_round: nextRound, failed: true };
                        // 回话原文进日志：没认出序号时得知道它到底说了什么
                        log('小萤火没回出序号，届时按既定顺序发牌兜底。它说的是：' + peek(raw));
                    }
                    saveStory();
                })
                .catch(function (err) {
                    if (chatChangedSince(homeToken)) return;
                    var fresh = story();
                    // 记为"本轮已试过"，避免玩家每重抽一次就重新调度一次、白烧额度
                    if (fresh) { fresh.clock.planned = { for_round: nextRound, failed: true }; saveStory(); }
                    log('小萤火出错（' + (err && err.message || err) + '），届时按既定顺序发牌兜底。');
                })
                .then(function () { planFlight = null; });
            return;
        }

        // supervise：God 现场裁决
        var recent2 = recentStoryText(12, READ_FUSE.story);
        var given = [];
        for (var g = Math.max(0, st.clues.length - 5); g < st.clues.length; g++) given.push(st.clues[g].text);
        planFlight = callSmallApi('api2', 'God', godSystemPrompt(st), godUserPrompt(st, recent2.text, given))
            .then(function (raw) {
                // 最要紧的一道：God 读的是这个聊天的秘密，落地时人若已走，整份作废。
                if (chatChangedSince(homeToken)) return;
                var fresh = story();
                if (!fresh || fresh.config.run_mode !== 'supervise' || fresh.status !== 'lit') return;
                var verdict = parseGodVerdict(raw, fresh);
                if (verdict.hold) {
                    fresh.clock.planned = { for_round: nextRound, hold: true };
                    log('God 裁决：此刻暂缓。');
                } else if (verdict.text) {
                    fresh.clock.planned = { for_round: nextRound, god_text: verdict.text };
                    log('God 已为下一次机会设计好一条指示。');
                } else {
                    fresh.clock.planned = { for_round: nextRound, hold: true };
                    log('God 的设计被安检拦下（' + verdict.reason + '），按暂缓处理。它写的是：' + peek(raw));
                }
                saveStory();
            })
            .catch(function (err) {
                if (chatChangedSince(homeToken)) return;
                var fresh = story();
                if (fresh) { fresh.clock.planned = { for_round: nextRound, failed: true }; saveStory(); }
                log('God 出错（' + (err && err.message || err) + '），届时本轮不投。');
            })
            .then(function () { planFlight = null; });
    }

    /* ---- AI 监督：God 提示词与裁决解析 ---- */

    function godSystemPrompt(st) {
        return buildPrompt('god', st);
    }

    function godUserPrompt(st, recentText, givenList) {
        var parts = [];
        parts.push('【完整秘密（绝密，仅你可见）】\n' + st.hidden_secret);
        parts.push('【近期剧情】\n' + (recentText || '（故事尚未开场）'));
        if (givenList.length) parts.push('【你此前已递出的指示（不要重复它们的意象）】\n' + givenList.map(function (t, i) { return (i + 1) + '. ' + t; }).join('\n'));
        parts.push('现在裁决：HOLD，或直接写出这一程的指示。');
        return parts.join('\n\n');
    }

    function parseGodVerdict(rawText, st) {
        var raw = trim(rawText);
        if (!raw) return { hold: true };
        if (/^HOLD\b/i.test(raw)) return { hold: true };
        // 剥掉可能的引号与代码块
        var text = raw.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '');
        text = trim(text.replace(/^[「"']+|[」"']+$/g, ''));
        if (text.length > 300) text = text.slice(0, 300);
        var vetted = vetClues([text], st);
        if (!vetted.pass.length) return { hold: false, text: '', reason: vetted.rejected[0].reason };
        return { hold: false, text: vetted.pass[0] };
    }

    function schedulerSystemPrompt(st) {
        return buildPrompt('scheduler', st);
    }

    function schedulerUserPrompt(recentText, candidates) {
        // 全池摊开、序号从 1 起——它只需要认一个数字，不用抄随机串。
        // 必须给完整原文：同样是在医院，胃病和孕检完全两回事，标签区分不了。
        var lines = ['【现在这场戏】', recentText || '（新故事，尚无剧情）', '', '【可选清单】'];
        for (var i = 0; i < candidates.length; i++) {
            lines.push((i + 1) + '. ' + candidates[i].text);
        }
        lines.push('');
        lines.push('现在这场戏在什么场合？从上面挑一条此刻演得出来的，只回它的序号（1～' + candidates.length + '）。');
        return lines.join('\n');
    }

    /* 解析器：直接在回话里搜候选 id 子串，出现位置最靠前者当选。
     * id 是随机串，不存在误匹配——这比让小模型写合法 JSON 可靠得多。 */
    /* 小萤火回话的识别。
     *
     * 它的活儿已经砍到最简：看场合、回一个序号。数字不会抄错，
     * 所以第一层就该命中。后两层只是兜底，防它多话。 */
    function matchPickIndex(rawText, candidates) {
        var text = String(rawText || '');
        var n = candidates.length;
        var i, m;

        // 第一层：开头的数字（它照规矩办事时就是这个）
        var head = text.replace(/^[\s\S]{0,40}?(?=\d)/, '').slice(0, 40);
        m = text.match(/(\d{1,3})/);
        if (m) {
            var v = parseInt(m[1], 10);
            if (v >= 1 && v <= n) return candidates[v - 1];
        }

        // 第二层：圈号 ①②③…（部分模型偏爱）
        var circled = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
        var best = null, bestPos = Infinity;
        for (i = 0; i < n && i < circled.length; i++) {
            var p2 = text.indexOf(circled.charAt(i));
            if (p2 >= 0 && p2 < bestPos) { bestPos = p2; best = candidates[i]; }
        }
        if (best) return best;

        // 第三层：它把原文复述了出来。取开头 10 字做指纹
        var flat = text.replace(/\s+/g, '');
        var txtBest = null, txtPos = Infinity;
        for (i = 0; i < n; i++) {
            var frag = trim(candidates[i].text).replace(/\s+/g, '').slice(0, 10);
            if (frag.length < 6) continue;
            var pos = flat.indexOf(frag);
            if (pos >= 0 && pos < txtPos) { txtPos = pos; txtBest = candidates[i]; }
        }
        return txtBest;
    }


    /* 小请求连接：独立配置，留空复用编译连接；零温度、短超时 */
    /* 公共小请求管道：不属于任何一幕，谁都能用。
     * 这样第一幕整个搬走时，第二幕不会跟着断。
     * profileKey 指哪份配置（'api2' 小萤火/God / 'api3' 星灯…），
     * 三项留空一律回退编译连接——与④连接里既有的规矩一致。 */
    var PROFILE_FALLBACK = { api2: 'api', api3: 'act_api' };   // 只在同一页内回退；跨页不借
    function resolveProfile(profileKey, label) {
        var s = settings();
        var own = s[profileKey] || {};
        var fbKey = PROFILE_FALLBACK[profileKey];
        var fb = (fbKey && s[fbKey]) || {};
        var prof = {
            url: trim(own.url) || trim(fb.url) || '',
            key: trim(own.key) || trim(fb.key) || '',
            model: trim(own.model) || trim(fb.model) || ''
        };
        if (!trim(prof.url) || !trim(prof.model)) {
            throw new Error(label + '连接未配置' + (fbKey ? '（本页可复用的主连接也是空的）' : '') + '。请到本页「连接」一节填写');
        }
        return prof;
    }

    function callSmallApi(profileKey, label, systemPrompt, userPrompt) {
        var prof;
        try { prof = resolveProfile(profileKey, label); }
        catch (e) { return Promise.reject(e); }
        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var request = fetch(normalizeApiUrl(prof.url), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (prof.key || '') },
            body: JSON.stringify({
                model: prof.model,
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                ],
                max_tokens: 200,
                temperature: 0,
                stream: false
            }),
            signal: controller ? controller.signal : undefined
        }).then(function (res) {
            if (!res.ok) return res.text().then(function (raw) { throw new Error('HTTP ' + res.status + '（' + String(raw).slice(0, 80) + '）'); });
            return res.text().then(function (raw) {
                try { return extractFromJsonText(raw); }
                catch (e) { return raw; }   // 有的中转裸回文本——反正解析器只搜 id 子串
            });
        });
        return tally(usageRole(profileKey, label), systemPrompt, userPrompt, withTimeout(request, 45000, function () { if (controller) controller.abort(); }));
    }

    /* God 的长回话管道（v3.13）。
     *
     * 上面那根小请求管道是给「回一个序号」「回 DONE / NOT_YET」修的：max_tokens 200、零温度、非流式。
     * 雾林的 God 从 v3.8 起一直借它发环境卡——五栏的一张牌两三百字起步，200 token 装不下，
     * 牌在半路被截断，落到解析器手里就成了「不是合法 JSON」。发牌和下雨都是成段的创作，
     * 所以单走一根：真流式（抗中转 60 秒掐线）、token 给够、温度可调。
     * 仍然只认本页的 God 连接，不跨页借。 */
    function callGodApi(label, systemPrompt, userPrompt, opts) {
        opts = opts || {};
        var profileKey = opts.profile || 'mist_api';   // 迷雾山雨页的雨和坎走 mist_api；萤火之罩走自己的 dome_api
        var prof;
        try { prof = resolveProfile(profileKey, 'God'); }
        catch (e) { return Promise.reject(e); }
        var api = {
            url: prof.url, key: prof.key, model: prof.model,
            max_tokens: opts.max_tokens || 2000,
            temperature: opts.temperature == null ? 0.8 : opts.temperature,
            timeout_s: opts.timeout_s || 300
        };
        return tally(usageRole(profileKey, label), systemPrompt, userPrompt, callStandaloneApi(systemPrompt, userPrompt, null, api));
    }

    /* 切换聊天：现场还原 */
    /* 守卫自检报告：必须等到真有聊天账本可写才发得出去。
     * 放在 boot() 里会被 log() 静默吞掉——那时候酒馆常常还没装载聊天。
     * 每次刷新页面只报一次。 */
    var guardReported = false;
    function reportGuardOnce() {
        if (guardReported) return;
        if (!story()) return;          // 还没有账本，下次聊天切换时再报
        guardReported = true;
        var tk = chatToken();
        if (tk) sysLog('🛡 v' + VERSION + ' 已装载，串场守卫启用（聊天身份来源：' + chatTokenSource + '）。');
        else sysLog('⚠ v' + VERSION + ' 已装载，但串场守卫未启用：这个酒馆版本取不到聊天身份。行为与旧版一致，只是编译中途切聊天仍可能丢结果。');
    }

    function onChatChanged() {
        clearInjection();  // 先清，防止上一个聊天的注入串场
        var st = story();
        if (!st) { renderPanel(); return; }
        reportGuardOnce();
        // 总电闸：闸关着只清不还原，连补退役都不做——那也是状态推进
        if (!isOn()) { syncPowerUi(); renderPanel(); return; }
        if (st.status === 'lit') {
            var current = activeClue(st);
            if (current) {
                if (current.delivered_count > 0) {
                    // 离场前已完成使命 → 补退役
                    current.used = true;
                    st.clock.active_id = null;
                    st.clock.cursor = usedCount(st);
                    log('回到这个故事：上次台上的线索已完成，补记退场。');
                } else {
                    if (injectText(current.text)) log('回到这个故事：台上线索恢复注入。');
                }
                saveStory();
            }
        }
        renderPanel();
    }

    /* ---- 点亮 / 熄灭 / 进度控制 ---- */

    function lightUp() {
        if (powerGate()) return;
        var st = story();
        if (!st) return toast('请先打开一个聊天', 'warning');
        readFormIntoStory();
        if (st.config.run_mode === 'supervise') {
            if (!trim(st.hidden_secret)) return toast('AI 监督模式：把隐藏脉络写好即可点亮，无需编译', 'warning');
            if (st.status === 'lit') return;
        } else {
            if (st.status !== 'compiled') return toast('先完成编译并确认线索，才能点亮', 'warning');
            if (!st.clues.length) return toast('没有可用线索', 'warning');
        }
        st.status = 'lit';
        if (!st.clock.lit_at) {
            st.clock.lit_at = nowIso();
            try { st.clock.lit_at_floor = (ctx().chat || []).length; } catch (e) { st.clock.lit_at_floor = 0; }
            st.clock.round = 0;
            st.clock.next_due = 1;   // 点亮后的第一条玩家消息即是第一次机会（宪法 5.4）
            st.clock.last_fire = 0;
            if (st.config.run_mode !== 'supervise') {
                var om = buildOrder(st);   // 摇一次，落盘，本局不再变
                log('发牌顺序已定：' + (om === 'random' ? '纯随机（盲撒）'
                    : om === 'tiered' ? '分层洗牌（段内随机、段间保序）' : '按编译顺序（浅→深）'));
            }
        }
        saveStory();
        log('🪇 故事点亮。你的下一次行动，就是第一束光的机会。');
        toast('小萤火已点亮', 'success');
        renderPanel();
    }

    /* 手动点灯：玩家嫌节奏慢时，立即投放一条（可指定），不等间隔。
     * 排程从当前轮重新顺延；本条同样随下一次回复送出、走完整簿记。 */
    function manualDispatch(clueId) {
        if (powerGate()) return;
        var st = story();
        if (!st) return toast('请先打开一个聊天', 'warning');
        if (st.status !== 'lit') return toast('先点亮故事，才能手动加灯', 'warning');
        if (st.config.run_mode === 'supervise') {
            return toast('AI 监督模式由 God 掌灯；想加快节奏可把间隔调小', 'info');
        }
        if (st.clock.active_id) return toast('台上还有一条在演，等它随你的下一条消息退场后再点', 'warning');
        var chosen = null;
        if (clueId) {
            chosen = findClue(st, clueId);
            if (!chosen || chosen.used) return toast('这条不在待命队列里', 'warning');
        } else {
            var picked = pickClueForRound(st);
            if (!picked) return toast('没有可投的线索了', 'warning');
            chosen = picked.clue;
        }
        st.clock.active_id = chosen.id;
        st.clock.planned = null;
        chosen.delivered_count = 0;
        chosen.fired_round = st.clock.round;
        if (!injectText(chosen.text)) { renderPanel(); return; }
        st.clock.last_fire = st.clock.round;
        st.clock.next_due = st.clock.round + clamp(parseInt(st.config.interval, 10) || 10, 1, 999);
        saveStory();
        log('手动加灯：一条线索' + (clueId ? '（你指定的）' : '') + '立即上台，将随下一次回复送出。后续排程从现在重新起算。');
        toast('已加一束光', 'success');
        renderPanel();
    }


    /* ---- 🎴 揭底 ----
     * 这个动作跟前面所有事情都是反的：前面一直在藏，这一下要全给。
     * 底牌一次性交给演员，让它演出揭晓那一场；同时给玩家一张复盘清单
     * ——「原来第 3 条那个批号就是答案」，那才是这一局的爆点。
     * 走线索那条通道（此刻已无线索要投），常驻到熄灭或清空为止。 */

    function revealText(st) {
        var isCase = st.config.kind === 'case';
        var v = isObject(st.verdict) ? st.verdict : null;
        // 案件：喂给演员的是那一句话，不是整份谜底——
        // 整份是给玩家复盘的，塞给演员它会照着念推理过程，戏就没了。
        var body = isCase && v && trim(v.oneline) ? trim(v.oneline)
            : isCase && v && trim(v.answer) ? trim(v.answer)
                : trim(st.hidden_secret);
        return [
            '【真相 · 现在可以说破了】',
            body,
            '',
            '这一局藏了很久的事，到此为止。',
            '接下来的演出请把它正面揭晓，并且接着当前这场戏往下演——',
            '让该知道的人知道，让该对上的账对上，让在场的人各自有反应。',
            '不必一句话说完，但不要再回避、不要再打岔、不要再制造新的悬念。'
        ].join('\n');
    }

    function revealStory() {
        if (powerGate()) return;
        var st = story();
        if (!st) return toast('请先打开一个聊天', 'warning');
        var vv = isObject(st.verdict) ? st.verdict : null;
        var hasAnswer = vv && (trim(vv.oneline) || trim(vv.answer));
        if (!trim(st.hidden_secret) && !hasAnswer) return toast('底牌是空的，没有可揭的', 'warning');
        if (st.config.kind === 'case' && !hasAnswer) {
            if (!window.confirm('这局案子没有存下谜底（编译时没拿到）。\n现在揭底只能把你写的底牌原文交给演员。\n\n仍要继续吗？')) return;
        }
        if (st.reveal_at) return toast('已经揭过底了', 'info');

        var text = revealText(st);
        if (hasResidualMacro(text)) return toast('底牌里有残留宏，已拦下——请检查隐藏脉络的文字', 'warning');

        st.reveal_at = nowIso();
        st.reveal_round = st.clock.round;
        // 台上若还有一条没送出的，让位给揭底
        st.clock.active_id = null;
        st.clock.planned = null;
        applyInjection(text);
        saveStory();

        var sent = 0, left = 0;
        for (var i = 0; i < st.clues.length; i++) {
            if (st.clues[i].used && !st.clues[i].dropped) sent++;
            else if (!st.clues[i].used) left++;
        }
        log('🎴 揭底。底牌已交给演员，下一次回复起可以正面揭晓。'
            + '这一局送出过 ' + sent + ' 条' + (left ? ('，还剩 ' + left + ' 条没用上') : '') + '。');
        toast('已揭底——复盘清单已在故事页展开', 'success');
        renderPanel();
    }

    function concludeStory() {
        var st = story();
        if (!st || st.status !== 'lit') return toast('只有点亮中的故事可以完结', 'warning');
        clearInjection();
        var left = 0;
        for (var i = 0; i < st.clues.length; i++) {
            if (!st.clues[i].used) { st.clues[i].used = true; st.clues[i].dropped = true; left++; }
        }
        st.clock.active_id = null;
        st.clock.planned = null;
        st.status = 'finished';
        saveStory();
        log('故事完结。' + (left ? '剩余 ' + left + ' 条线索安静退场——它们是备料，不是任务。' : '所有线索恰好用尽。'));
        toast('故事已完结', 'success');
        renderPanel();
    }

    function extinguish() {
        var st = story();
        if (!st || st.status !== 'lit') return;
        st.status = 'compiled';
        clearInjection();
        saveStory();
        log('故事暂时熄灭。进度已保留（第 ' + st.clock.round + ' 轮，已送 ' + st.clock.cursor + ' 条），随时可以再点亮。');
        renderPanel();
    }

    function resetProgress() {
        var st = story();
        if (!st) return;
        clearInjection();
        for (var i = 0; i < st.clues.length; i++) { st.clues[i].used = false; st.clues[i].dropped = false; delete st.clues[i].blocked; st.clues[i].delivered_count = 0; }
        st.clock = blankStory().clock;
        st.clock.planned = null;
        st.reveal_at = null; st.reveal_round = 0;   // 揭过的底也一起收回，否则重开一局开局就是明牌
        if (st.status === 'lit' || st.status === 'finished') st.status = 'compiled';
        saveStory();
        log('进度已归零，线索完好。可以重新点亮。');
        renderPanel();
    }

    function rewindOneRound() {
        var st = story();
        if (!st || st.status !== 'lit') return toast('只有点亮状态下才能回拨', 'warning');
        if (st.clock.round <= 0) return toast('已经在第 0 轮', 'warning');
        st.clock.round -= 1;
        saveStory();
        log('轮钟回拨一格，现在是第 ' + st.clock.round + ' 轮。（删了楼可以用这个手动校正）');
        renderPanel();
    }

    function wipeStory() {
        var st = chatStoryContainer();
        if (!st) return;
        clearInjection();
        var c = ctx();
        c.chatMetadata[EXT_NAME] = blankStory();
        saveStory();
        toast('本聊天的故事已清空', 'info');
        renderPanel();
    }

    /* ================================================================
     * 8. UI（普通用户只看人话；作者模式才见线索原文）
     * ================================================================ */

    function statusLine() {
        var st = story();
        if (!st) return { text: '还没有打开聊天。', next: '打开一个角色聊天后再回来。' };
        if (compileState.running) return { text: '正在编译……', next: '等它写完，或点「停止」。' };
        switch (st.status) {
            case 'empty':
                if (st.config.run_mode === 'supervise') {
                    return { text: '这个聊天还没有故事。', next: 'AI 监督模式：写下隐藏脉络后直接点亮，God 现场设计每一程光。' };
                }
                if (st.draft && isArray(st.draft.clues) && st.draft.clues.length) {
                    return { text: '上次编译中断，已保住 ' + st.draft.clues.length + ' 条草稿。', next: '点「编译」即可从断点续跑。' };
                }
                return { text: '这个聊天还没有故事。', next: '在「故事」里写下隐藏脉络，然后点「编译」。' };
            case 'compiled':
                return {
                    text: '已备好 ' + st.clues.length + ' 条线索' + (st.clock.round > 0 ? '（进度保留在第 ' + st.clock.round + ' 轮）' : '') + '。',
                    next: st.config.author_mode ? '在「线索预览」确认内容，然后点亮。' : '确认无误就点亮。'
                };
            case 'lit': {
                var current = activeClue(st);
                var sent = st.clock.cursor;
                var floorNow = 0;
                try { floorNow = (ctx().chat || []).length; } catch (e) { }
                var floorTag = floorNow ? '（酒馆第 ' + floorNow + ' 楼）' : '';
                var base = st.config.run_mode === 'supervise'
                    ? ('第 ' + st.clock.round + ' 轮' + floorTag + ' · God 已递 ' + sent + ' 程光')
                    : ('第 ' + st.clock.round + ' 轮' + floorTag + ' · 已送 ' + sent + '/' + st.clues.length + ' 条');
                if (st.clock.round === 0) {
                    return { text: base + ' · 已点亮。', next: '你的下一条消息就是第一束光的机会，不用等间隔。' };
                }
                if (current && current.delivered_count > 0) {
                    return { text: base + ' · 一条线索正在演出中。', next: '正常继续对话即可；重抽也会带着它。' };
                }
                if (current) {
                    return { text: base + ' · 一条线索已上台，等待下一次回复。', next: '等 AI 回复，或直接继续。' };
                }
                var smartNote = '';
                if (st.config.run_mode === 'smart') {
                    smartNote = (st.clock.planned && st.clock.planned.for_round === st.clock.round + 1)
                        ? ' 小萤火已挑好下一条。' : ' 小萤火将在空档里挑牌。';
                }
                if (st.config.run_mode === 'supervise') {
                    var p = st.clock.planned;
                    smartNote = (p && p.for_round === st.clock.round + 1)
                        ? (p.god_text ? ' God 已设计好下一程。' : ' God 裁决暂缓。')
                        : ' God 将在空档里裁决。';
                }
                var gap = Math.max(0, st.clock.next_due - st.clock.round);
                return { text: base + ' · 下一条预计在第 ' + st.clock.next_due + ' 轮（还差你 ' + gap + ' 条消息）。', next: '正常玩就好，到点它自己来。' + smartNote };
            }
            case 'finished':
                return { text: '所有 ' + st.clues.length + ' 条线索都已送完。', next: '想再来一轮就「重置进度」，或「清空」开新故事。' };
        }
        return { text: '状态：' + st.status, next: '' };
    }

    /* 顶上那个对话框跟着当前页走：停在哪一幕，小萤火就报哪一幕的状态。
     * 以前它永远在报第一幕——人停在星星点灯页，头顶说的却是「下一条线索第 31 轮见」。
     * 三页的渲染函数各自调它，不在当前页的那两次调用直接作废。 */
    function sayStatus(page, text, next) {
        if ((settings().page || 'veil') !== page) return;
        var $s = $('#' + PANEL_ID + ' .lcl2-status');
        $s.children('.lcl2-status-text').text(text || '');
        $s.children('.lcl2-status-next').text(next ? '→ ' + next : '');
    }

    // hidePanel / togglePanel 和初次挂载都用内联 display；读 style 不触发手机重新排版。
    function panelClosed() {
        if (rehearsal) return true;
        var el = document.getElementById(PANEL_ID);
        return !el || el.style.display === 'none';
    }

    function renderPanel() {
        if (panelClosed()) { syncFloater(); return; }
        var $root = $('#' + PANEL_ID);
        if (!$root.length) return;
        var st = story();
        var line = statusLine();
        sayStatus('veil', line.text, line.next);
        (function () {
            var $bar = $root.find('.lcl2-bar');
            if ((settings().page || 'veil') !== 'veil') { $bar.hide(); return; }   // 进度条是第一幕的，别的页不挂
            if (!st || (st.status !== 'lit' && st.status !== 'finished')) { $bar.hide(); return; }
            var pct = 0, label = '';
            if (st.config.run_mode === 'supervise') {
                var totalR = clamp(parseInt(st.config.total_rounds, 10) || 100, 1, 9999);
                pct = Math.min(100, Math.round(st.clock.round / totalR * 100));
                label = '轮数 ' + st.clock.round + ' / ' + totalR;
            } else {
                var totalC = st.clues.length || 1;
                pct = Math.min(100, Math.round(st.clock.cursor / totalC * 100));
                label = '线索 ' + st.clock.cursor + ' / ' + totalC;
            }
            $bar.show();
            $bar.find('.lcl2-bar-fill').css('width', pct + '%');
            $bar.find('.lcl2-bar-label').text(label);
        }());

        // 表单值（仅当无焦点时回填，避免打字被覆盖）
        if (st) {
            var isCase = st.config.kind === 'case';
            $('input[name=lcl2_kind][value=' + (isCase ? 'case' : 'secret') + ']').prop('checked', true);
            $('#lcl2_secret_label').text(isCase
                ? '案子的底牌（谁做的 · 怎么做的 · 为什么 · 表面证据指向谁——演员永远看不到这里）'
                : '隐藏脉络（写给小萤火的完整秘密，演员永远看不到这里）');
            $('#lcl2_secret').attr('placeholder', isCase
                ? '例：城南那批走私方便面是仓管老周经手的，他用弟弟的身份证租了三号库。表面证据都指向货运司机小李——因为老周把提货单塞进了小李的车。真正对不上的是三号库的用电记录。'
                : '例：她并非将军府的亲生小姐。二十年前生母把她托付至此，只留下半枚玉袖扣。她隐瞒身世，是为了护住一个还活着的人……');
            fillIfIdle('#lcl2_secret', st.hidden_secret);
            fillIfIdle('#lcl2_banned', st.banned_words.join('，'));
            fillIfIdle('#lcl2_protected', st.protected_words.join('，'));
            fillIfIdle('#lcl2_total', st.config.total_rounds);
            fillIfIdle('#lcl2_interval', st.config.interval);
            fillIfIdle('#lcl2_count', st.config.clue_count);
            $('#lcl2_intensity').val(st.config.intensity);
            $('#lcl2_order').val(st.config.order_mode || 'sequential');
            $('input[name=lcl2_runmode][value="' + (st.config.run_mode || 'uniform') + '"]').prop('checked', true);
            $('#lcl2_author').prop('checked', !!st.config.author_mode);
        }
        var s = settings();
        fillIfIdle('#lcl2_api_url', s.api.url);
        fillIfIdle('#lcl2_api_key', s.api.key);
        fillIfIdle('#lcl2_api_model', s.api.model);
        fillIfIdle('#lcl2_api_timeout', s.api.timeout_s);
        fillIfIdle('#lcl2_api_maxtok', s.api.max_tokens);
        fillIfIdle('#lcl2_depth', s.depth);
        fillIfIdle('#lcl2_api2_url', s.api2.url);
        fillIfIdle('#lcl2_api2_key', s.api2.key);
        fillIfIdle('#lcl2_api2_model', s.api2.model);
        fillIfIdle('#lcl2_act_api_url', s.act_api.url);
        fillIfIdle('#lcl2_act_api_key', s.act_api.key);
        fillIfIdle('#lcl2_act_api_model', s.act_api.model);
        fillIfIdle('#lcl2_act_api_timeout', s.act_api.timeout_s);
        fillIfIdle('#lcl2_act_api_maxtok', s.act_api.max_tokens);
        $('#lcl2_act_api_use_tavern').prop('checked', !!s.act_api.use_tavern);
        fillIfIdle('#lcl2_api3_url', s.api3.url);
        fillIfIdle('#lcl2_api3_key', s.api3.key);
        fillIfIdle('#lcl2_api3_model', s.api3.model);
        fillIfIdle('#lcl2_mist_api_url', s.mist_api.url);
        fillIfIdle('#lcl2_mist_api_key', s.mist_api.key);
        fillIfIdle('#lcl2_mist_api_model', s.mist_api.model);
        fillIfIdle('#lcl2_dome_api_url', s.dome_api.url);
        fillIfIdle('#lcl2_dome_api_key', s.dome_api.key);
        fillIfIdle('#lcl2_dome_api_model', s.dome_api.model);
        fillIfIdle('#lcl2_rain_sum_tags', s.rain_sum_tags);
        fillIfIdle('#lcl2_rain_full_n', s.rain_full_n);
        fillIfIdle('#lcl2_ctx_strip', s.ctx_strip);
        fillIfIdle('#lcl2_ctx_prefer', s.ctx_prefer);
        $('#lcl2_use_tavern').prop('checked', !!s.use_tavern);

        renderClueList();
        renderRecap();
        renderPromptDrawer();
        renderLog();
        renderButtons();
        renderActPanel();
        renderMistPanel();
        renderHabits();
        renderGuide();
        renderAlerts();
        renderFloorNote();
        renderOnAir();
        renderTurnDesk();
        renderUsage();
        renderDefaults();
        syncFloater();
    }

    function fillIfIdle(sel, value) {
        var $el = $(sel);
        if ($el.length && !$el.is(':focus')) $el.val(value == null ? '' : value);
    }

    function renderButtons() {
        syncFloater();
        var st = story();
        var lit = st && st.status === 'lit';
        var compiled = st && st.status === 'compiled';
        var busy = compileState.running;
        $('#lcl2_btn_compile').prop('disabled', busy || lit).toggle(!busy);
        // 追加与编译不同：正点亮着也能补货，这才是它存在的理由
        var canAppend = st && st.clues.length && !busy && st.config.run_mode !== 'supervise';
        $('#lcl2_btn_append').prop('disabled', !canAppend);
        $('.lcl2-append').toggle(!!(st && st.clues.length && st.config.run_mode !== 'supervise'));
        $('#lcl2_btn_stop').toggle(busy);
        $('#lcl2_btn_light').prop('disabled', !compiled || busy);
        $('#lcl2_btn_off').prop('disabled', !lit);
        // 揭底：点亮或完结状态下都能揭（有人喜欢发完了再揭），揭过就锁。
        // 不用原生 disabled：iOS WebView 会额外洗白按钮文字，导致只剩 emoji。
        // 改用 data + aria 保留原有可用条件，只把三个阶段讲清楚。
        var revealState = st && st.reveal_at ? 'done'
            : st && (lit || st.status === 'finished') ? 'ready'
                : 'waiting';
        var revealHtml = revealState === 'done'
            ? '<span class="lcl2-reveal-main">✓ 已揭底</span><span class="lcl2-sm">真相已交给演员</span>'
            : revealState === 'ready'
                ? '<span class="lcl2-reveal-main">🎴 揭底</span><span class="lcl2-sm">现在可以揭晓</span>'
                : '<span class="lcl2-reveal-main">🎴 揭底</span><span class="lcl2-sm">点亮后可用</span>';
        $('#lcl2_btn_reveal')
            .prop('disabled', false)
            .attr('data-reveal-state', revealState)
            .attr('aria-disabled', revealState === 'ready' ? 'false' : 'true')
            .attr('title', revealState === 'waiting'
                ? '先编译并点亮故事，才能把底牌交给演员'
                : revealState === 'done' ? '这一局已经揭过底' : '把底牌一次性交给演员，正面揭晓')
            .html(revealHtml);
        $('#lcl2_btn_rewind').prop('disabled', !lit);
    }


    /* ---- 🎴 复盘清单 ----
     * 揭底之后才出现，列的是「这一局你真的收到过什么」，按送出顺序。
     * 不受作者模式约束——盲玩的人才最需要它，而此刻已经没有可剧透的了。
     * 那句「原来第 3 条那个批号就是答案」，就发生在这张表上。 */
    function renderRecap() {
        var $host = $('#lcl2_recap');
        if (!$host.length) return;
        var st = story();
        var revealed = st && st.reveal_at;
        $('#lcl2_recap_sec').toggle(!!revealed);
        if (!revealed) return;

        var sent = [], unused = [];
        for (var i = 0; i < st.clues.length; i++) {
            var c = st.clues[i];
            if (c.used && !c.dropped) sent.push(c);
            else if (!c.used || c.dropped) unused.push(c);
        }
        sent.sort(function (a, b) { return (a.fired_round || 0) - (b.fired_round || 0); });

        var html = '';
        var vd = isObject(st.verdict) ? st.verdict : null;
        if (st.config.kind === 'case' && vd && trim(vd.answer)) {
            html += '<div class="lcl2-answer"><div class="lcl2-answer-t">🔍 谜底</div>'
                + '<div class="lcl2-answer-b">' + esc(trim(vd.answer)).replace(/\n/g, '<br>') + '</div></div>';
        }
        if (!sent.length) {
            html += '<div class="lcl2-dim">这一局一条也没送出。</div>';
        } else {
            html += '<div class="lcl2-dim">这一局送出过 ' + sent.length + ' 条，按顺序：</div>';
            for (i = 0; i < sent.length; i++) {
                var r = sent[i].fired_round;
                html += '<div class="lcl2-recap-item">'
                    + '<span class="lcl2-recap-n">' + (i + 1) + '</span>'
                    + '<span class="lcl2-recap-r">' + (r ? ('第 ' + r + ' 轮') : '—') + '</span>'
                    + '<span class="lcl2-recap-t">' + esc(sent[i].text) + '</span></div>';
            }
        }
        if (unused.length) {
            html += '<div class="lcl2-dim" style="margin-top:10px">另有 ' + unused.length + ' 条没用上（它们是备料，不是遗漏）：</div>';
            for (i = 0; i < unused.length; i++) {
                html += '<div class="lcl2-recap-item lcl2-recap-off">'
                    + '<span class="lcl2-recap-n">·</span><span class="lcl2-recap-r">未用</span>'
                    + '<span class="lcl2-recap-t">' + esc(unused[i].text) + '</span></div>';
            }
        }
        $host.html(html);
    }

    function renderClueList(force) {
        var $list = $('#lcl2_clues');
        if (!$list.length) return;
        /* 用户正在某条线索里打字时绝不重建列表——
         * innerHTML 重写会连光标带内容一起抹掉（iOS WebView 尤其致命）。
         * 与 fillIfIdle 同一套纪律：有焦点就让位，等失焦后的下一次渲染再补。 */
        if (!force && $list.find('textarea:focus').length) { clueListDirty = true; return; }
        clueListDirty = false;
        var st = story();
        if (!st || !st.clues.length) { $list.html('<div class="lcl2-dim">（还没有编译好的线索）</div>'); return; }
        if (!st.config.author_mode) {
            var sent = usedCount(st);
            $list.html('<div class="lcl2-dim">盲玩模式：共 ' + st.clues.length + ' 条已备好，已送出 ' + sent + ' 条。内容保密，惊喜留给你自己。</div>');
            return;
        }
        var html = '';
        for (var j = 0; j < st.clues.length; j++) {
            var clue = st.clues[j];
            var badge = clue.blocked ? '<span class="lcl2-badge lcl2-badge-dropped">已拦</span>'
                : clue.dropped ? '<span class="lcl2-badge lcl2-badge-dropped">已弃</span>'
                : clue.used ? '<span class="lcl2-badge lcl2-badge-used">已送</span>'
                : (st.clock.active_id === clue.id ? '<span class="lcl2-badge lcl2-badge-active">台上</span>'
                    : '<span class="lcl2-badge">排队</span>');
            var canDispatch = !clue.used && st.status === 'lit' && !st.clock.active_id && st.config.run_mode !== 'supervise';
            html += '<div class="lcl2-clue" data-id="' + esc(clue.id) + '">'
                + '<div class="lcl2-clue-head">#' + (j + 1) + ' ' + badge
                + (canDispatch ? '<span class="lcl2-clue-fire" title="立即投放这条">🪇 投</span>' : '')
                + '<span class="lcl2-clue-move" data-dir="-1" title="上移">↑</span>'
                + '<span class="lcl2-clue-move" data-dir="1" title="下移">↓</span>'
                + '<span class="lcl2-clue-del" title="删除这条">✕</span></div>'
                + '<textarea class="lcl2-clue-text text_pole" rows="2">' + esc(clue.text) + '</textarea>'
                + '</div>';
        }
        $list.html(html);
    }


    /* ---- 提示词抽屉：渲染 ---- */

    var promptSlotsDirty = false;

    function renderPromptDrawer(force) {
        var $wrap = $('#lcl2_prompt_slots');
        if (!$wrap.length) return;
        var st = story();
        var s = settings();
        var pinned = st && st.config.prompt_preset;
        var effective = activePresetFor(st);
        var isBuiltin = !effective;

        // 预设下拉
        var $sel = $('#lcl2_preset_sel');
        if ($sel.length && !$sel.is(':focus')) {
            var opts = '<option value="builtin">内置（不可改）</option>';
            var list = presetList();
            for (var i = 0; i < list.length; i++) {
                opts += '<option value="' + esc(list[i].id) + '">' + esc(list[i].name) + '</option>';
            }
            $sel.html(opts).val(s.prompt_presets.active);
        }
        $('#lcl2_preset_pin').prop('checked', !!pinned).prop('disabled', !st);
        $('#lcl2_preset_del').prop('disabled', isBuiltin);
        $('#lcl2_preset_rename').prop('disabled', isBuiltin);

        var note;
        if (pinned && findPreset(pinned)) {
            note = '这个故事固定用「' + findPreset(pinned).name + '」，不受上面的全局选择影响。';
        } else if (pinned) {
            note = '这个故事原本固定的预设已被删除，已自动回到内置。';
        } else if (isBuiltin) {
            note = '内置是永远干净的参照，改不动。想改就点「新建副本」。';
        } else {
            note = '正在编辑「' + effective.name + '」。改动立即生效于之后的编译与 God 裁决——已编译好的线索不会变，想让新腔调生效需要重新编译。';
        }
        $('#lcl2_preset_note').text(note);

        // 打字期间不重建（与线索列表同一套纪律）
        if (!force && $wrap.find('textarea:focus').length) { promptSlotsDirty = true; return; }
        promptSlotsDirty = false;

        var html = '';
        for (var m = 0; m < PROMPT_SLOT_META.length; m++) {
            var meta = PROMPT_SLOT_META[m];
            var val = effective && typeof effective[meta.key] === 'string'
                ? effective[meta.key] : BUILTIN_PROMPTS[meta.key];
            var changed = effective && trim(val) !== trim(BUILTIN_PROMPTS[meta.key]);
            html += '<div class="lcl2-slot" data-slot="' + meta.key + '">'
                + '<div class="lcl2-slot-head">'
                + '<span>' + esc(meta.title) + (changed ? '<span class="lcl2-slot-dot" title="已改过">●</span>' : '') + '</span>'
                + (isBuiltin ? '' : '<span class="lcl2-slot-reset" title="把这一格还原成内置">还原</span>')
                + '</div>'
                + '<textarea class="lcl2-slot-text text_pole" rows="' + meta.rows + '"'
                + (isBuiltin ? ' readonly' : '') + '>' + esc(val) + '</textarea>'
                + '<div class="lcl2-dim lcl2-slot-hint">占位符：' + esc(meta.vars) + '<br>' + esc(meta.owned) + '</div>'
                + '</div>';
        }
        $wrap.html(html);
    }

    var intervalLogTimer = null;
    var clueListDirty = false;   // 因用户正在打字而跳过的重建，失焦后补上


    var logRenderTimer = null;
    function renderLogSoon() {
        if (panelClosed()) return;
        if (logRenderTimer) return;
        logRenderTimer = setTimeout(function () { logRenderTimer = null; renderLog(); }, 150);
    }

    function renderOneLog(sel, entries) {
        var $log = $(sel);
        if (!$log.length) return;
        if (!isArray(entries) || !entries.length) { $log.html('<div class="lcl2-dim">（暂无记录）</div>'); return; }
        var html = '';
        for (var i = entries.length - 1; i >= 0; i--) {
            var e = entries[i];
            var time = String(e.t).slice(11, 19);
            html += '<div class="lcl2-log-line"><span class="lcl2-log-time">' + esc(time) + '</span>' + esc(e.msg) + '</div>';
        }
        $log.html(html);
    }

    /* 两幕各记各的流水。跨幕的系统消息（守卫自检、版本）两边都写一条——
     * 它不属于任何一幕，但你在哪一页都该看得见。 */
    function renderLog() {
        if (panelClosed()) return;
        var st = story();
        renderOneLog('#lcl2_log', st && st.log);
        var ab = st && isObject(st.act_book) ? st.act_book : null;
        renderOneLog('#lcl2_act_log', ab && ab.ledger);
        renderOneLog('#lcl2_mist_log', st && st.sky_ledger);
        var mb = st && isObject(st.mist_book) ? st.mist_book : null;
        renderOneLog('#lcl2_dome_log', mb && mb.ledger);
    }

    function setCompileUi(running, text) {
        $('#lcl2_progress').text(text || '');
        renderButtons();
    }

    function readFormIntoStory() {
        var st = story();
        if (panelClosed()) return st;
        if (!st) return null;
        st.hidden_secret = String($('#lcl2_secret').val() || '');
        st.banned_words = String($('#lcl2_banned').val() || '').split(/[,，\n]/).map(trim).filter(Boolean);
        st.protected_words = String($('#lcl2_protected').val() || '').split(/[,，\n]/).map(trim).filter(Boolean);
        st.config.total_rounds = clamp(parseInt($('#lcl2_total').val(), 10) || 100, 1, 9999);
        var oldInterval = st.config.interval;
        st.config.interval = clamp(parseInt($('#lcl2_interval').val(), 10) || 10, 1, 999);
        // 间隔一改就重算下一次上台，否则「我改了怎么没反应」——
        // 但至少还要再等一条消息，绝不会一改就当场炸出来一条。
        if (st.status === 'lit' && st.config.interval !== oldInterval && st.clock.last_fire > 0) {
            var wantDue = Math.max(st.clock.round + 1, st.clock.last_fire + st.config.interval);
            if (wantDue !== st.clock.next_due) {
                st.clock.next_due = wantDue;
                // 数字框每敲一下都触发 input，不防抖会同一秒刷三条日志
                if (intervalLogTimer) clearTimeout(intervalLogTimer);
                intervalLogTimer = setTimeout(function () {
                    intervalLogTimer = null;
                    var cur = story();
                    if (cur && cur.status === 'lit') {
                        log('间隔改为每 ' + cur.config.interval + ' 轮一条，下一条重算到第 ' + cur.clock.next_due + ' 轮。');
                    }
                }, 900);
            }
        }
        var manualCount = parseInt($('#lcl2_count').val(), 10);
        st.config.clue_count = clamp(manualCount || Math.ceil(st.config.total_rounds / st.config.interval), 1, 200);
        st.config.intensity = String($('#lcl2_intensity').val() || 'standard');
        st.config.order_mode = String($('#lcl2_order').val() || 'sequential');
        var rm = String($('input[name=lcl2_runmode]:checked').val() || st.config.run_mode || 'uniform');
        if (rm === 'uniform' || rm === 'smart' || rm === 'supervise') st.config.run_mode = rm;
        var kd = String($('input[name=lcl2_kind]:checked').val() || st.config.kind || 'secret');
        if (kd === 'secret' || kd === 'case') st.config.kind = kd;
        st.config.author_mode = $('#lcl2_author').prop('checked');
        saveStory();
        return st;
    }

    function readFormIntoSettings() {
        var s = settings();
        if (panelClosed()) return s;   // 面板关着时从快捷命令进来，隐藏的旧表单没有写回权
        s.api.url = trim($('#lcl2_api_url').val());
        s.api.key = trim($('#lcl2_api_key').val());
        s.api.model = trim($('#lcl2_api_model').val());
        s.api.timeout_s = clamp(parseInt($('#lcl2_api_timeout').val(), 10) || 240, 30, 900);
        s.api.max_tokens = clamp(parseInt($('#lcl2_api_maxtok').val(), 10) || 4000, 500, 32000);
        s.use_tavern = $('#lcl2_use_tavern').prop('checked');
        s.depth = clamp(parseInt($('#lcl2_depth').val(), 10) || 1, 0, 20);
        s.api2.url = trim($('#lcl2_api2_url').val());
        s.api2.key = trim($('#lcl2_api2_key').val());
        s.api2.model = trim($('#lcl2_api2_model').val());
        s.act_api.url = trim($('#lcl2_act_api_url').val());
        s.act_api.key = trim($('#lcl2_act_api_key').val());
        s.act_api.model = trim($('#lcl2_act_api_model').val());
        s.act_api.timeout_s = clamp(parseInt($('#lcl2_act_api_timeout').val(), 10) || 240, 30, 900);
        s.act_api.max_tokens = clamp(parseInt($('#lcl2_act_api_maxtok').val(), 10) || 4000, 500, 32000);
        s.act_api.use_tavern = $('#lcl2_act_api_use_tavern').prop('checked');
        s.api3.url = trim($('#lcl2_api3_url').val());
        s.api3.key = trim($('#lcl2_api3_key').val());
        s.api3.model = trim($('#lcl2_api3_model').val());
        s.mist_api.url = trim($('#lcl2_mist_api_url').val());
        s.mist_api.key = trim($('#lcl2_mist_api_key').val());
        s.mist_api.model = trim($('#lcl2_mist_api_model').val());
        if ($('#lcl2_dome_api_url').length) {
            s.dome_api.url = trim($('#lcl2_dome_api_url').val());
            s.dome_api.key = trim($('#lcl2_dome_api_key').val());
            s.dome_api.model = trim($('#lcl2_dome_api_model').val());
        }
        if ($('#lcl2_rain_sum_tags').length) {
            s.rain_sum_tags = String($('#lcl2_rain_sum_tags').val() || '');
            s.rain_full_n = clamp(parseInt($('#lcl2_rain_full_n').val(), 10) || 0, 0, 40);
        }
        s.ctx_strip = String($('#lcl2_ctx_strip').val() || '');
        s.ctx_prefer = String($('#lcl2_ctx_prefer').val() || '');
        saveSettings();
        return s;
    }

    function testConnection() {
        readFormIntoSettings();
        $('#lcl2_test_result').text('测试中……');
        callCompilerApi(
            '你是连通性测试。只输出 {"clues":["ok"]}，不要任何别的字。',
            '请输出。',
            null
        ).then(function (raw) {
            var ok = false;
            try { ok = parseCluesJson(raw).length > 0; } catch (e) { }
            $('#lcl2_test_result').text(ok ? '✓ 通了，且模型能按格式回话。' : '△ 通了，但模型没按格式回话（编译时有本地修复兜底，可先试试）。');
        }).catch(function (err) {
            $('#lcl2_test_result').text('✗ ' + (err && err.message || err));
        });
    }

    /* 通用连接块：url / key / model + 拉取模型 + 测试。
     * prefix 同时是设置里的 profile 键（act_api / api3 / mist_api）。 */
    /* 三页连接各管各的（v3.8.1），代价是同一套地址密钥要填三遍。
     * 这一排是「抄」不是「借」：点一下把那一页此刻的地址 / 密钥 / 模型原样抄过来，
     * 抄完两页各改各的，谁也不跟着谁变——分家的规矩不破。 */
    var CONN_PAGES = [['api', '帷幕沙漏'], ['act_api', '星星点灯'], ['mist_api', '迷雾山雨'], ['dome_api', '萤火之罩']];
    function connPageName(prof) {
        for (var i = 0; i < CONN_PAGES.length; i++) if (CONN_PAGES[i][0] === prof) return CONN_PAGES[i][1];
        return prof;
    }
    function connCopyRowHtml(to) {
        var h = '<div class="lcl2-row lcl2-copy-row"><span class="lcl2-dim">懒得再填？抄别页的：</span>';
        for (var i = 0; i < CONN_PAGES.length; i++) {
            if (CONN_PAGES[i][0] === to) continue;
            h += '<button type="button" class="menu_button lcl2-conn-copy" data-from="' + CONN_PAGES[i][0] + '" data-to="' + to + '">' + CONN_PAGES[i][1] + '</button>';
        }
        return h + '</div>';
    }
    function copyConnProfile(s, from, to) {
        var src = s[from], dst = s[to];
        if (from === to || !isObject(src) || !isObject(dst) || !trim(src.url)) return false;
        dst.url = src.url; dst.key = src.key; dst.model = src.model;
        if (dst.timeout_s !== undefined && src.timeout_s !== undefined) dst.timeout_s = src.timeout_s;
        if (dst.max_tokens !== undefined && src.max_tokens !== undefined) dst.max_tokens = src.max_tokens;
        return true;
    }

    function connBlockHtml(prefix, title, desc, opts) {
        opts = opts || {};
        var h = '';
        h += '<label class="lcl2-label"><span class="lcl2-b">' + esc(title) + '</span>' + (desc ? ('（' + esc(desc) + '）') : '') + '</label>';
        h += '<input id="lcl2_' + prefix + '_url" class="text_pole" type="text" placeholder="API 地址' + (opts.optional ? '（可留空）' : '') + '">';
        h += '<input id="lcl2_' + prefix + '_key" class="text_pole" type="password" placeholder="密钥' + (opts.optional ? '（可留空）' : '') + '" style="margin-top:6px">';
        h += '<div class="lcl2-model-row" style="margin-top:6px">';
        h += '<input id="lcl2_' + prefix + '_model" class="text_pole" type="text" placeholder="模型名' + (opts.optional ? '（可留空）' : '') + '">';
        h += '<button class="menu_button lcl2-conn-models" data-prof="' + prefix + '" title="从这个 API 拉取模型列表">拉取模型</button>';
        h += '</div>';
        if (opts.compile) {
            h += '<label class="checkbox_label"><input id="lcl2_' + prefix + '_use_tavern" type="checkbox"><span>使用酒馆当前连接（非流式，长任务可能被中转掐断）</span></label>';
            h += '<div class="lcl2-grid">';
            h += '<div><label class="lcl2-label">超时（秒）</label><input id="lcl2_' + prefix + '_timeout" class="text_pole" type="number" min="30" max="900"></div>';
            h += '<div><label class="lcl2-label">max_tokens</label><input id="lcl2_' + prefix + '_maxtok" class="text_pole" type="number" min="500"></div>';
            h += '</div>';
        }
        if (opts.copy) h += connCopyRowHtml(prefix);
        h += '<div class="lcl2-row">';
        h += '<button class="menu_button lcl2-conn-test" data-prof="' + prefix + '" data-label="' + esc(opts.label || title) + '">测试</button>';
        h += '<span id="lcl2_' + prefix + '_test_result" class="lcl2-dim"></span>';
        h += '</div>';
        return h;
    }

    function panelHtml() {
        return '' +
        '<div id="' + PANEL_ID + '" class="lcl2-panel" style="display:none">' +
        '  <div class="lcl2-head">' +
        '    <span class="lcl2-mark" aria-hidden="true"></span>' +
        '    <div class="lcl2-brand"><span class="lcl2-b">小萤火</span><span class="lcl2-brand-sub">LUCIOLE · VEIL ENGINE</span></div>' +
        '    <span class="lcl2-head-ver">v' + VERSION + '</span>' +
        '    <button id="lcl2_power" class="lcl2-power" type="button" title="总电闸"><span class="lcl2-power-knob"></span></button>' +
        '    <span id="lcl2_dock" class="lcl2-theme-toggle lcl2-dock-toggle" role="button" title="靠边停"></span>' +
        '    <span id="lcl2_theme" class="lcl2-theme-toggle" role="button" title="切换日夜"></span>' +
        '    <span id="lcl2_close" class="lcl2-close" role="button" title="关闭">✕</span>' +
        '  </div>' +
        '  <div class="lcl2-mode-row">' +
        '    <button class="lcl2-mode lcl2-mode-on" type="button" data-page="veil" title="第一幕 · 藏信息"><span class="lcl2-mode-no">01</span><span class="lcl2-b">帷幕沙漏</span><span class="lcl2-sm">藏信息</span></button>' +
        '    <button class="lcl2-mode" type="button" data-page="act" title="第二幕 · 分镜成长"><span class="lcl2-mode-no">02</span><span class="lcl2-b">星星点灯</span><span class="lcl2-sm">分镜成长</span></button>' +
        '    <button class="lcl2-mode" type="button" data-page="mist" title="迷雾山雨 · 剧情雨与崎岖：往你的戏里投东西"><span class="lcl2-mode-no">03</span><span class="lcl2-b">迷雾山雨</span><span class="lcl2-sm">雨 · 坎</span></button>' +
        '    <button class="lcl2-mode" type="button" data-page="dome" title="萤火之罩 · 走进 God 的领域：无限流 / 剧本杀 / 穿越 / 探案"><span class="lcl2-mode-no">04</span><span class="lcl2-b">萤火之罩</span><span class="lcl2-sm">棋局</span></button>' +
        '  </div>' +
        '  <div class="lcl2-body">' +

        '      <div id="lcl2_off_banner" class="lcl2-off-banner" style="display:none">' +
        '        <div class="lcl2-off-title">⚡ 总闸拉下 · 小萤火此刻不干活</div>' +
        '        <div class="lcl2-off-desc">不注入、不走轮钟，进度停在原地。下面照样可以改配置、编译线索、写幕本——合上闸就接着跑。</div>' +
        '        <button id="lcl2_power_on" class="menu_button lcl2-power-on" type="button">合上总闸</button>' +
        '      </div>' +

        '      <div class="lcl2-status">' +
        '        <div class="lcl2-status-text"></div>' +
        '        <div class="lcl2-status-next"></div>' +
        '        <div class="lcl2-bar" style="display:none"><div class="lcl2-bar-fill"></div><span class="lcl2-bar-label"></span></div>' +
        '        <div class="lcl2-status-alert" style="display:none">' +
        '          <span class="lcl2-alert-text"></span>' +
        '          <span class="lcl2-alert-go" role="button">看日志</span>' +
        '          <span class="lcl2-alert-x" role="button" title="知道了">✕</span>' +
        '        </div>' +
        '        <div class="lcl2-status-note" style="display:none">' +
        '          <span class="lcl2-note-text"></span>' +
        '          <span class="lcl2-note-btns">' +
        '            <span class="lcl2-note-all" role="button" style="display:none">看整局回退点</span>' +
        '            <span class="lcl2-note-veil" role="button">线索回拨一轮</span>' +
        '            <span class="lcl2-note-step" role="button">步骤退回上一步</span>' +
        '            <span class="lcl2-note-rain" role="button" style="display:none"></span>' +
        '            <span class="lcl2-note-bump" role="button" style="display:none"></span>' +
        '            <span class="lcl2-note-dome" role="button" style="display:none"></span>' +
        '            <span class="lcl2-note-x" role="button" title="不用管">✕</span>' +
        '          </span>' +
        '        </div>' +
        '      </div>' +
        '      <div id="lcl2_guide" class="lcl2-guide" style="display:none"></div>' +

        '      <div id="lcl2_page_veil" class="lcl2-page">' +
        '      <details class="lcl2-sec" data-sec="veil.story" open><summary><span class="lcl2-no">1</span><span class="lcl2-sum-t">故事</span></summary>' +
        '        <label class="lcl2-label">玩法</label>' +
        '        <div class="lcl2-kind-row">' +
        '          <label class="lcl2-kind"><input type="radio" name="lcl2_kind" value="secret"><span>🌿 藏一个秘密<span class="lcl2-sm">真千金 · 带球跑 · 某组织是反派</span></span></label>' +
        '          <label class="lcl2-kind"><input type="radio" name="lcl2_kind" value="case"><span>🔍 查一桩案子<span class="lcl2-sm">底牌你来写。想让 God 出题、自己也当玩家，去萤火之罩</span></span></label>' +
        '        </div>' +
        '        <label class="lcl2-label" id="lcl2_secret_label">隐藏脉络（写给小萤火的完整秘密，演员永远看不到这里）</label>' +
        '        <textarea id="lcl2_secret" class="text_pole lcl2-secret" rows="6" placeholder="例：她并非将军府的亲生小姐。二十年前生母把她托付至此，只留下半枚玉袖扣。她隐瞒身世，是为了护住一个还活着的人……"></textarea>' +
        '        <label class="lcl2-label">绝对禁词（线索里绝不能出现的词，逗号分隔，可留空）</label>' +
        '        <input id="lcl2_banned" class="text_pole" type="text" placeholder="例：亲生，生母的名字">' +
        '        <label class="lcl2-label" for="lcl2_protected">真相保护词（可选，逗号分隔，只在本地拦截，不随提示词发送）</label>' +
        '        <input id="lcl2_protected" class="text_pole" type="text" placeholder="例：半枚玉袖扣，青鸾印">' +
        '        <div class="lcl2-habits-wrap">' +
        '          <div class="lcl2-row">' +
        '            <button id="lcl2_habits_gen" class="menu_button">🐾 生成习性单</button>' +
        '            <span id="lcl2_habits_state" class="lcl2-dim"></span>' +
        '          </div>' +
        '          <div class="lcl2-dim lcl2-help">模型要替你演 user 时，不知道底牌会 OOC，知道了三把就漏。习性单只写她<span class="lcl2-b">怎么活着</span>，不写为什么——粘进你的角色栏，演员照着演也能演出底牌的影子，自己却不知道。</div>' +
        '          <div id="lcl2_habits_card" class="lcl2-habits-card" style="display:none">' +
        '            <div id="lcl2_habits"></div>' +
        '            <div class="lcl2-row">' +
        '              <button id="lcl2_habits_copy" class="menu_button lcl2-manual">📋 复制全部</button>' +
        '              <button id="lcl2_habits_retry" class="menu_button">🔄 重抽</button>' +
        '              <button id="lcl2_habits_clear" class="menu_button lcl2-danger-soft">清空</button>' +
        '            </div>' +
        '          </div>' +
        '        </div>' +
        '        <div class="lcl2-grid">' +
        '          <div><label class="lcl2-label">预计总轮数</label><input id="lcl2_total" class="text_pole" type="number" min="1"></div>' +
        '          <div><label class="lcl2-label">每隔几轮一条</label><input id="lcl2_interval" class="text_pole" type="number" min="1"></div>' +
        '          <div><label class="lcl2-label">线索条数<span class="lcl2-sm lcl2-dim">（建议多备些当余量）</span></label><input id="lcl2_count" class="text_pole" type="number" min="1" placeholder="自动"></div>' +
        '          <div><label class="lcl2-label">发牌顺序</label><select id="lcl2_order" class="text_pole">' +
        '            <option value="sequential">按编译顺序（浅→深）</option>' +
        '            <option value="tiered">分层洗牌（段内随机）</option>' +
        '            <option value="random">纯随机（盲撒）</option>' +
        '          </select></div>' +
        '          <div><label class="lcl2-label">线索力度</label><select id="lcl2_intensity" class="text_pole">' +
        '            <option value="gentle">轻柔</option><option value="standard" selected>标准</option><option value="clear">清晰</option>' +
        '          </select></div>' +
        '        </div>' +
        '        <label class="lcl2-label">运行方式</label>' +
        '        <div class="lcl2-run-row">' +
        '          <label class="lcl2-run"><input type="radio" name="lcl2_runmode" value="uniform" checked><span><span class="lcl2-b">⏳ 均匀散落</span><span class="lcl2-sm">提前排好 · 按时发牌 · 运行零 API</span></span></label>' +
        '          <label class="lcl2-run"><input type="radio" name="lcl2_runmode" value="smart"><span><span class="lcl2-b">🃏 智能调度</span><span class="lcl2-sm">小模型现场选牌 · 失败自动按顺序兜底</span></span></label>' +
        '          <label class="lcl2-run"><input type="radio" name="lcl2_runmode" value="supervise"><span><span class="lcl2-b">👁 AI 监督</span><span class="lcl2-sm">God 现场设计每一程光 · 无需编译 · 建议连强模型</span></span></label>' +
        '        </div>' +
        '        <label class="checkbox_label"><input id="lcl2_author" type="checkbox" checked><span>作者模式（可预览和修改线索；关掉即盲玩）</span></label>' +
        '        <div class="lcl2-row">' +
        '          <button id="lcl2_btn_compile" class="menu_button">✦ 编译</button>' +
        '          <button id="lcl2_btn_stop" class="menu_button" style="display:none">停止</button>' +
        '        </div>' +
        '        <details class="lcl2-sec lcl2-append" data-sec="veil.append"><summary><span class="lcl2-no lcl2-no-sym">＋</span><span class="lcl2-sum-t">追加线索<span class="lcl2-sm">不覆盖现有的</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">现有线索和进度一条不动，只往池子末尾补新的。已送出的和还在排队的都会告诉小萤火，避免撞车。</div>' +
        '          <label class="lcl2-label">追加几条</label>' +
        '          <input id="lcl2_append_n" class="text_pole" type="number" min="1" max="200" value="10">' +
        '          <label class="lcl2-label">本次追加的额外要求（可留空）</label>' +
        '          <textarea id="lcl2_append_note" class="text_pole lcl2-secret" rows="3" placeholder="例：这批补在中段深度，别比现有最深的更接近真相；多写城南码头一带的迹象；不要再出现袖扣。"></textarea>' +
        '          <div class="lcl2-row">' +
        '            <button id="lcl2_btn_append" class="menu_button lcl2-manual">＋ 追加</button>' +
        '          </div>' +
        '        </details>' +
        '        <div class="lcl2-row">' +
        '          <span id="lcl2_progress" class="lcl2-dim"></span>' +
        '        </div>' +
        '      </details>' +

        '      <details id="lcl2_recap_sec" class="lcl2-sec" data-sec="veil.recap" open style="display:none"><summary><span class="lcl2-no lcl2-no-sym">🎴</span><span class="lcl2-sum-t">复盘<span class="lcl2-sm">这一局你收到过什么</span></span></summary>' +
        '        <div id="lcl2_recap"></div>' +
        '      </details>' +
        '      <details class="lcl2-sec" data-sec="veil.clues"><summary><span class="lcl2-no">2</span><span class="lcl2-sum-t">线索预览</span></summary>' +
        '        <div id="lcl2_clues"></div>' +
        '      </details>' +

        '      <details class="lcl2-sec" data-sec="veil.run" open><summary><span class="lcl2-no">3</span><span class="lcl2-sum-t">点亮</span></summary>' +
        '        <div class="lcl2-row">' +
        '          <button id="lcl2_btn_light" class="menu_button">🪇 点亮</button>' +
        '          <button id="lcl2_btn_off" class="menu_button">熄灭</button>' +
        '          <button id="lcl2_btn_rewind" class="menu_button" title="删过楼可以用这个校正轮数">回拨一轮</button>' +
        '          <button id="lcl2_btn_reveal" class="menu_button lcl2-manual" data-reveal-state="waiting" aria-disabled="true" title="点亮后可用"><span class="lcl2-reveal-main">🎴 揭底</span><span class="lcl2-sm">点亮后可用</span></button>' +
        '          <button id="lcl2_btn_conclude" class="menu_button" title="剧情走到头了就收——没发完的线索安静退场">完结</button>' +
        '        </div>' +
        '        <div class="lcl2-row">' +
        '          <button id="lcl2_btn_manual" class="menu_button lcl2-manual">✚ 再来一束光</button>' +
        '          <span class="lcl2-dim">嫌节奏慢就点一下：立即投放下一条，不等间隔</span>' +
        '        </div>' +
        '        <div class="lcl2-row">' +
        '          <button id="lcl2_btn_reset" class="menu_button lcl2-danger-soft">重置进度</button>' +
        '          <button id="lcl2_btn_wipe" class="menu_button lcl2-danger">清空本聊天故事</button>' +
        '        </div>' +
        '      </details>' +

        '      <details class="lcl2-sec" data-sec="veil.conn"><summary><span class="lcl2-no">4</span><span class="lcl2-sum-t">连接<span class="lcl2-sm">本页专用：编译 / 小萤火 / God</span></span></summary>' +
        '        <label class="checkbox_label"><input id="lcl2_use_tavern" type="checkbox"><span>使用酒馆当前连接（非流式，长编译可能被中转掐断；建议优先用下方独立 API）</span></label>' +
        '        <label class="lcl2-label">独立 API 地址</label>' +
        '        <input id="lcl2_api_url" class="text_pole" type="text" placeholder="例：https://api.deepseek.com 或中转地址">' +
        '        <label class="lcl2-label">密钥</label>' +
        '        <input id="lcl2_api_key" class="text_pole" type="password" placeholder="sk-...">' +
        '        <label class="lcl2-label">模型名</label>' +
        '        <div class="lcl2-model-row">' +
        '          <input id="lcl2_api_model" class="text_pole" type="text" placeholder="例：deepseek-chat / claude-sonnet-4-6">' +
        '          <button id="lcl2_btn_models" class="menu_button" title="从 API 拉取可用模型列表">拉取模型</button>' +
        '        </div>' +
        '        <div class="lcl2-grid">' +
        '          <div><label class="lcl2-label">超时（秒）</label><input id="lcl2_api_timeout" class="text_pole" type="number" min="30" max="900"></div>' +
        '          <div><label class="lcl2-label">单批 max_tokens</label><input id="lcl2_api_maxtok" class="text_pole" type="number" min="500"></div>' +
        '          <div><label class="lcl2-label">注入深度</label><input id="lcl2_depth" class="text_pole" type="number" min="0" max="20"></div>' +
        '        </div>' +
        connCopyRowHtml('api') +
        '        <div class="lcl2-row">' +
        '          <button id="lcl2_btn_test" class="menu_button">测试连接</button>' +
        '          <span id="lcl2_test_result" class="lcl2-dim"></span>' +
        '        </div>' +
        '        <div class="lcl2-hr"></div>' +
        '        <label class="lcl2-label"><span class="lcl2-b">小萤火 / God 连接</span>（小萤火只对场合、回一个数字，便宜快模型足够；AI 监督建议强模型；三项留空 = 复用上方编译连接）</label>' +
        '        <input id="lcl2_api2_url" class="text_pole" type="text" placeholder="小萤火 API 地址（可留空）">' +
        '        <input id="lcl2_api2_key" class="text_pole" type="password" placeholder="小萤火密钥（可留空）" style="margin-top:6px">' +
        '        <div class="lcl2-model-row" style="margin-top:6px">' +
        '          <input id="lcl2_api2_model" class="text_pole" type="text" placeholder="调度员/God 模型名（可留空）">' +
        '          <button id="lcl2_btn_models2" class="menu_button" title="从调度员 API 拉取模型列表">拉取模型</button>' +
        '        </div>' +
        '        <div class="lcl2-row">' +
        '          <button id="lcl2_btn_test2" class="menu_button">测试调度员</button>' +
        '          <span id="lcl2_test2_result" class="lcl2-dim"></span>' +
        '        </div>' +
        '        <div class="lcl2-hr"></div>' +
        '        <label class="lcl2-label"><span class="lcl2-b">上下文清洗</span>（编译取材与调度员/God 读楼层前先清洗，避免思维链噪音）</label>' +
        '        <label class="lcl2-label">剔除这些标签块（逗号分隔，另自动去掉 HTML 注释和 &lt;draw&gt; 绘图段）</label>' +
        '        <input id="lcl2_ctx_strip" class="text_pole" type="text" placeholder="thinking, cot, 思维链">' +
        '        <label class="lcl2-label">只取这些标签块的内容（可留空；填了且楼层里有，就只读块内文本，如你预设的正文/摘要标签）</label>' +
        '        <input id="lcl2_ctx_prefer" class="text_pole" type="text" placeholder="例：正文, summary">' +
        '      </details>' +

        '      <details class="lcl2-sec" data-sec="veil.prompt"><summary><span class="lcl2-no">5</span><span class="lcl2-sum-t">提示词<span class="lcl2-sm">进阶 · 不改也能用</span></span></summary>' +
        '        <div class="lcl2-row lcl2-preset-row">' +
        '          <select id="lcl2_preset_sel" class="text_pole"></select>' +
        '          <button id="lcl2_preset_new" class="menu_button" title="从当前这套复制一份出来改">新建副本</button>' +
        '          <button id="lcl2_preset_rename" class="menu_button">重命名</button>' +
        '          <button id="lcl2_preset_del" class="menu_button lcl2-danger">删除</button>' +
        '        </div>' +
        '        <label class="lcl2-check"><input type="checkbox" id="lcl2_preset_pin"> 本故事固定用这套（不勾就跟随上面的全局选择）</label>' +
        '        <div id="lcl2_preset_note" class="lcl2-dim"></div>' +
        '        <div id="lcl2_prompt_slots"></div>' +
        '      </details>' +
        '      <details class="lcl2-sec" data-sec="veil.log"><summary><span class="lcl2-no">6</span><span class="lcl2-sum-t">帷幕日志</span></summary>' +
        '        <div id="lcl2_log" class="lcl2-log"></div>' +
        '      </details>' +
        '      </div>' +

        '      <div id="lcl2_page_act" class="lcl2-page" style="display:none">' +
        '        <div id="lcl2_act_status" class="lcl2-status-text" style="margin:6px 0 10px"></div>' +
        '        <div id="lcl2_act_end" class="lcl2-act-end" style="display:none">' +
        '          <button id="lcl2_act_mist" class="menu_button">🏮 交给萤火之罩</button>' +
        '        </div>' +

        '        <details class="lcl2-sec" data-sec="act.steps" open><summary><span class="lcl2-no">1</span><span class="lcl2-sum-t">🎬 剧情步骤<span class="lcl2-sm">一轮一步 · 贴耳</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">你说清楚想玩什么，小萤火<span class="lcl2-b">强制</span>把它想成 N 步；之后每一轮只把<span class="lcl2-b">一步</span>贴到演员耳边，后面的步骤它看不见——所以它没法一层就把山登完回家。步骤<span class="lcl2-b">只给事件，不给反应</span>：下雨了是事件，抱在一起是反应；反应留给你们两个演。想的过程会实时流到下面。</div>' +
        '          <textarea id="lcl2_step_wish" class="text_pole" rows="3" placeholder="例：男女主去登山。我想要丰富的登山过程：路上采摘、找地方写生、半路突降大雨被困、男主保护女主转移到安全的地方。"></textarea>' +
        '          <div class="lcl2-row">' +
        '            <label class="lcl2-inline">切成 <input id="lcl2_step_want" class="text_pole lcl2-step-num" type="number" min="2" max="20"> 步</label>' +
        '            <label class="lcl2-inline">每步 <input id="lcl2_step_per" class="text_pole lcl2-step-num" type="number" min="1" max="9"> 轮</label>' +
        '          </div>' +
        '          <div class="lcl2-kind-row" style="margin-top:8px">' +
        '            <label class="lcl2-kind"><input type="radio" name="lcl2_step_link" value="follow"><span>🔗 接着现场<span class="lcl2-sm">第一步从正文停下的地方长出来：同一个地点、同一个时刻。适合「我们出发去登山吧」之后接登山。</span></span></label>' +
        '            <label class="lcl2-kind"><input type="radio" name="lcl2_step_link" value="fresh"><span>✂ 另起一段<span class="lcl2-sm">上一段戏演完了，这段换地方或跳时间，第一步就是转场。只按角色卡、世界书、总脉络想，不把上一段的人和事扯进来。</span></span></label>' +
        '          </div>' +
        '          <div class="lcl2-row">' +
        '            <button id="lcl2_step_split" class="menu_button lcl2-manual">🎬 想成步骤</button>' +
        '            <span id="lcl2_step_split_state" class="lcl2-dim"></span>' +
        '          </div>' +
        '          <details id="lcl2_step_think" class="lcl2-step-think"><summary class="lcl2-dim">🧠 分析（模型边想边流过来）</summary><div id="lcl2_step_live" class="lcl2-step-live"></div></details>' +
        '          <div id="lcl2_step_status" class="lcl2-status-text" style="margin:10px 0 4px"></div>' +
        '          <div class="lcl2-row">' +
        '            <button id="lcl2_step_more" type="button" class="menu_button lcl2-manual" style="display:none" title="上一段演完了：顺着它往下再想一段，从现场接">🎬 接着想下一段</button>' +
        '            <button id="lcl2_step_go" class="menu_button lcl2-manual">▶ 开始推进</button>' +
        '            <button id="lcl2_step_next" class="menu_button">下一步 →</button>' +
        '            <button id="lcl2_step_back" class="menu_button lcl2-danger-soft">← 上一步</button>' +
        '            <button id="lcl2_step_stop" class="menu_button">⏹ 停</button>' +
        '          </div>' +
        '          <div id="lcl2_step_list"></div>' +
        '          <details class="lcl2-act-add"><summary class="lcl2-dim">＋ 手写追加一步</summary>' +
        '            <input id="lcl2_step_name" type="text" class="text_pole" placeholder="小标题，例：突降大雨">' +
        '            <textarea id="lcl2_step_text" class="text_pole" rows="3" placeholder="这一轮世界里发生的一件事。只给事件与谁知道什么，不写任何一方的反应、动作、台词"></textarea>' +
        '            <div class="lcl2-row"><button id="lcl2_step_add" class="menu_button">＋ 加一步</button></div>' +
        '          </details>' +
        '          <div class="lcl2-dim lcl2-help">「开始推进」当场把第一步贴上，你下一条消息的回复就演它；回复落地后你再发言，才换下一步——重抽不换步，连发不吞步。翻早翻晚点「上一步」「下一步」。正在贴着的那一步改了字会立刻重贴。步骤走完自动撤下，演员回到只有幕本的状态。幕本管这一阶段的<span class="lcl2-b">走向</span>，步骤管这一回合的<span class="lcl2-b">落点</span>，两个同时挂着不冲突。</div>' +
        '        </details>' +

        '        <details class="lcl2-sec" data-sec="act.board" open><summary><span class="lcl2-no">2</span><span class="lcl2-sum-t">分镜<span class="lcl2-sm">一次只挂一幕，演员看不见前后</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">把整本大纲直接给模型，它第一轮就把高潮演了。这里剧本在小萤火手里，演员手里永远只有这一页——后面几段它根本看不见，所以演不出来。</div>' +
        '          <div class="lcl2-sub"><span class="lcl2-b">✨ 扔大纲</span></div>' +
        '          <textarea id="lcl2_act_outline" class="text_pole" rows="5" placeholder="随便怎么写都行。例：我想玩带球跑——发现怀孕，偷偷走，几年后带娃重逢，他不知道娃是他的，慢慢发现，最后不是强制爱，是他低头求和好。"></textarea>' +
        '          <div class="lcl2-row">' +
        '            <input id="lcl2_act_want" class="text_pole lcl2-act-want" type="number" min="0" max="12" placeholder="几幕(空=自动)">' +
        '            <button id="lcl2_act_split" class="menu_button lcl2-manual">✨ 切成星</button>' +
        '            <span id="lcl2_act_split_state" class="lcl2-dim"></span>' +
        '          </div>' +
        '          <div class="lcl2-sub"><span class="lcl2-b">幕列表</span><span class="lcl2-sm lcl2-dim">　切出来的能改能删能调序</span></div>' +
        '          <div id="lcl2_act_list"></div>' +
        '          <details class="lcl2-act-add"><summary class="lcl2-dim">＋ 手写追加一幕</summary>' +
        '            <input id="lcl2_act_name" type="text" class="text_pole" placeholder="幕名，例：27-30 巨变">' +
        '            <textarea id="lcl2_act_play" class="text_pole" rows="3" placeholder="演什么 + 想要什么戏"></textarea>' +
        '            <textarea id="lcl2_act_forbid" class="text_pole" rows="2" placeholder="不准：这一段绝对不能发生的事"></textarea>' +
        '            <input id="lcl2_act_done" type="text" class="text_pole" placeholder="到位：演到什么算完（给你和领航员看，不给演员）">' +
        '            <div class="lcl2-row"><button id="lcl2_act_add" class="menu_button">＋ 加一幕</button></div>' +
        '          </details>' +
        '        </details>' +

        '        <details class="lcl2-sec" data-sec="act.run" open><summary><span class="lcl2-no">3</span><span class="lcl2-sum-t">开演</span></summary>' +
        '          <label class="lcl2-label">怎么翻页</label>' +
        '          <div class="lcl2-kind-row">' +
        '            <label class="lcl2-kind"><input type="radio" name="lcl2_act_pilot" value="pilot"><span>🔭 领航员<span class="lcl2-sm">每次回复落地后读现场，判这一幕「到位」了没。到位即翻；轮数是兜底上限。连接在本页 ⑥</span></span></label>' +
        '            <label class="lcl2-kind"><input type="radio" name="lcl2_act_pilot" value="clock"><span>⏱ 轮钟<span class="lcl2-sm">零 API。每幕数满几轮就翻，跟戏演到哪儿无关，翻早翻晚你手动纠</span></span></label>' +
        '          </div>' +
        '          <div class="lcl2-grid">' +
        '            <div><label class="lcl2-label" id="lcl2_act_rounds_label">全局默认每幕几轮（每幕可单独覆盖）</label><input id="lcl2_act_rounds" class="text_pole" type="number" min="1" max="999"></div>' +
        '            <div id="lcl2_act_pilot_min_wrap"><label class="lcl2-label">本幕至少演几轮再问</label><input id="lcl2_act_pilot_min" class="text_pole" type="number" min="0" max="99"></div>' +
        '          </div>' +
        '          <div id="lcl2_act_pilot_state" class="lcl2-dim"></div>' +
        '          <div class="lcl2-row">' +
        '            <button id="lcl2_act_lock" class="menu_button">✨ 开演</button>' +
        '            <button id="lcl2_act_next" class="menu_button">推进下一幕 →</button>' +
        '            <button id="lcl2_act_back" class="menu_button lcl2-danger-soft">← 撤回上一幕</button>' +
        '          </div>' +
        '          <div class="lcl2-row">' +
        '            <button id="lcl2_act_reconnect" class="menu_button">🔀 从这里接上</button>' +
        '            <button id="lcl2_act_ask" class="menu_button">🔭 问领航员</button>' +
        '          </div>' +
        '          <div class="lcl2-dim lcl2-help">翻页只看两样：领航员说「到位」，或轮数演满。翻早了点「撤回」。「问领航员」随时可点，它会把看到的写进日志——轮钟模式下问出来只记不翻。<span class="lcl2-b">你自己拐了弯</span>——剧情走到大纲外面去了——点「从这里接上」，小萤火只重切后面的幕，当前幕不动。<span class="lcl2-b">演员自己拐弯</span>靠每幕的「不准」拦，跟这些按钮没关系。</div>' +
        '        </details>' +

        '        <details class="lcl2-sec" data-sec="act.map"><summary><span class="lcl2-no">4</span><span class="lcl2-sum-t">🌠 星图</span></summary>' +
        '          <div id="lcl2_act_map"></div>' +
        '        </details>' +

        '        <details class="lcl2-sec" data-sec="act.brief"><summary><span class="lcl2-no">5</span><span class="lcl2-sum-t">随身须知<span class="lcl2-sm">逃生口 · 优先用第一幕的习性单</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">想让模型替你演 user 又不漏底牌，<span class="lcl2-b">优先去帷幕沙漏 ① 生成「习性单」</span>粘进你的角色栏——只写她怎么活着，不写为什么，零暴露。这里是逃生口：直接写底牌，按一下才进上下文，管完即撤。进过上下文那一轮写出的正文会永久留在楼里。</div>' +
        '          <textarea id="lcl2_brief_text" class="text_pole" rows="4" placeholder="例：user 的真实身份是狐狸，顶替了原本的沈家小姐。她对血腥味会本能不适，听见铃铛会下意识回避。"></textarea>' +
        '          <div class="lcl2-grid" style="margin-top:6px">' +
        '            <div><label class="lcl2-label">按一次管几轮</label><input id="lcl2_brief_n" class="text_pole" type="number" min="1" max="10"></div>' +
        '            <div style="display:flex;align-items:flex-end"><span id="lcl2_brief_state" class="lcl2-dim"></span></div>' +
        '          </div>' +
        '          <div class="lcl2-row">' +
        '            <button id="lcl2_brief_go" class="menu_button lcl2-manual">📌 这一轮带上</button>' +
        '            <button id="lcl2_brief_off" class="menu_button">立刻撤下</button>' +
        '          </div>' +
        '          <div class="lcl2-dim lcl2-help">也可以用 <span class="lcl2-code">/lc-brief</span> 绑一个 Quick Reply，在发送前一键带上。管的轮数越多暴露面越大，建议先用 1。</div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="act.conn"><summary><span class="lcl2-no">6</span><span class="lcl2-sum-t">连接<span class="lcl2-sm">本页专用：切星 · 剧情步骤 / 领航员</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">这一页自己的连接，与其余三页互不干涉。切星与「想成步骤」都走这一条，是长任务，建议强模型（要看流式分析，地址得支持流式）；领航员只回 DONE / NOT_YET，便宜快模型足够，三项留空 = 复用本页的切星连接。</div>' +
        connBlockHtml('act_api', '切星连接', '大纲→幕', { compile: true, label: '切星', copy: true }) +
        '          <div class="lcl2-hr"></div>' +
        connBlockHtml('api3', '领航员连接', '判「到位」；留空复用切星连接', { optional: true, label: '领航员' }) +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="act.log"><summary><span class="lcl2-no">7</span><span class="lcl2-sum-t">星灯日志</span></summary>' +
        '          <div id="lcl2_act_log" class="lcl2-log"></div>' +
        '        </details>' +
        '      </div>' +

        '      <div id="lcl2_page_mist" class="lcl2-page" style="display:none">' +
        '        <div id="lcl2_sky_status" class="lcl2-status-text" style="margin:6px 0 10px"></div>' +
        '        <details class="lcl2-sec" data-sec="mist.rain" open><summary><span class="lcl2-no">1</span><span class="lcl2-sum-t">剧情雨<span class="lcl2-sm">God 往故事里投事件</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">主演模型算力有限，又护着自己的角色，戏容易越演越平。开了雨，<span class="lcl2-b">God 每隔几轮往故事里投一件事</span>：它读角色卡全部、你的人设全部、角色世界书全部、未隐藏楼层的摘要，看着此刻的现场，写一件它自己最想看的事——狗血的、天马行空的、搞笑的都行。God 只给事件，怎么接是你们两个人的戏。这一页和萤火之罩不掺合：罩开着的时候，雨自动歇着。</div>' +
        '          <label class="lcl2-label">想淋什么雨（点选，可多选，三组可以混着勾；一个不选 = 随 God；没有想玩的就点「＋ 自拟」）</label>' +
        '          <div id="lcl2_rain_tones" class="lcl2-chips"></div>' +
        '          <details id="lcl2_rain_depot" class="lcl2-step-think"><summary class="lcl2-dim">🗂 自拟预设仓<span id="lcl2_rain_depot_n"></span></summary>' +
        '            <div class="lcl2-dim">上面这几个不对胃口，就自己拟：修仙、甜甜恋爱、职场、末日求生……起个名字，写一段话告诉 God 这种雨是什么样的，存进仓里就多一个口味签，想拟多少拟多少。<span class="lcl2-b">仓是全局的</span>，换聊天、换角色都还在；勾不勾是每个聊天自己的事。说明只给 God 看，不进演员上下文。</div>' +
        '            <div id="lcl2_rain_depot_list"></div>' +
        '            <label class="lcl2-label">新拟一个</label>' +
        '            <input id="lcl2_rain_new_name" class="text_pole" type="text" maxlength="12" placeholder="名字（例：修仙）">' +
        '            <textarea id="lcl2_rain_new_text" class="text_pole" rows="3" placeholder="写给 God：这种雨是什么样的。例：修仙世界里会有的事——秘境开启、宗门大比、天劫将至、仇家寻上山门、一件来历不明的法宝认主。有机缘也要有劫数，别写成纯打怪升级。"></textarea>' +
        '            <div class="lcl2-row"><button id="lcl2_rain_new_add" type="button" class="menu_button lcl2-manual">＋ 存进仓里</button></div>' +
        '            <label class="checkbox_label"><input id="lcl2_rain_no_builtin" type="checkbox"><span>收起内置的口味签（只用我自己拟的）</span></label>' +
        '          </details>' +
        '          <label class="checkbox_label" title="不让 God 自己挑调子"><input id="lcl2_rain_dice" type="checkbox"><span>🎲 掷骰子定调子（勾了几种时，每一场下哪一种由骰子抽，不让 God 自己挑——它有惯性，总挑顺手的那一两种；一个都没勾＝在所有签里抽）</span></label>' +
        '          <label class="lcl2-label">还想说的（只给 God 看：想看的桥段、想见的人、绝对不要的）</label>' +
        '          <textarea id="lcl2_rain_taste" class="text_pole" rows="3" placeholder="例：多来点修罗场，他的前任和我的青梅最好撞在同一张桌上。可以离谱，但不要死人，不要失忆梗。"></textarea>' +
        '          <div class="lcl2-grid">' +
        '            <div><label class="lcl2-label">每几轮下一场（1 = 每轮都下）</label><input id="lcl2_rain_every" class="text_pole" type="number" min="1" max="99"></div>' +
        '            <div style="display:flex;align-items:flex-end"><label class="checkbox_label" title="落下来之前不显示这一场写了什么"><input id="lcl2_rain_blind" type="checkbox"><span>盲淋（落下来之前不给我看）</span></label></div>' +
        '          </div>' +
        '          <div class="lcl2-row">' +
        '            <button id="lcl2_rain_start" class="menu_button lcl2-manual">🌧 开雨</button>' +
        '            <button id="lcl2_rain_now" class="menu_button">⚡ 现在下一场</button>' +
        '            <button id="lcl2_rain_skip" class="menu_button">这一场不要</button>' +
        '            <button id="lcl2_rain_stop" class="menu_button lcl2-danger-soft">雨停</button>' +
        '          </div>' +
        '          <div id="lcl2_rain_state" class="lcl2-dim"></div>' +
        '          <div id="lcl2_rain_drop"></div>' +
        '          <div class="lcl2-dim lcl2-help">开雨：God 当场写第一场，贴到演员耳边，你下一条消息的回复里落下。之后到点了，God 在你读回复的空档里写下一场，<span class="lcl2-b">你下一次行动之后落下</span>。一场雨只管一个回合（重抽也带着它），你再发言它就退场记进雨迹。「现在下一场」不等到点、让 God 按此刻重写；「这一场不要」撤下不落。God 的连接在本页的「连接」一格，要读的料多，建议强模型、长上下文。</div>' +
        '          <details class="lcl2-step-think"><summary class="lcl2-dim">📖 God 读什么（摘要怎么认）</summary>' +
        '            <div class="lcl2-dim">范围是固定的：角色卡全部、你的人设全部、角色世界书里全部启用的条目、聊天里<span class="lcl2-b">没被隐藏</span>的楼层。隐藏楼（/hide）演员看不到，God 也不读。没隐藏的楼里，最近几层读全文（God 得知道此刻的现场），更早的每层读摘要：楼里有下面这些标签块就只读块内的字，没有就读正文。两种写法都认：&lt;摘要&gt;…&lt;/摘要&gt;，和标题写着「摘要」的折叠块。第一幕的秘密、第二幕的幕本不给它。点下面的按钮能看到它实际会读到的全文——摘要对没对上，一眼就知道。</div>' +
        '            <div class="lcl2-grid">' +
        '              <div><label class="lcl2-label">摘要标签（逗号分隔）</label><input id="lcl2_rain_sum_tags" class="text_pole" type="text" placeholder="摘要, summary, 小结, 总结"></div>' +
        '              <div><label class="lcl2-label">最近几层读全文</label><input id="lcl2_rain_full_n" class="text_pole" type="number" min="0" max="40"></div>' +
        '            </div>' +
        '            <div class="lcl2-row"><button id="lcl2_rain_peek" type="button" class="menu_button">🔍 看看 God 会读到什么</button></div>' +
        '            <div id="lcl2_rain_read_line" class="lcl2-dim" style="display:none"></div>' +
        '            <div id="lcl2_rain_read" class="lcl2-step-live" style="display:none"></div>' +
        '          </details>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="mist.raintrail"><summary><span class="lcl2-no">2</span><span class="lcl2-sum-t">雨迹<span class="lcl2-sm">下过的每一场</span></span></summary>' +
        '          <div id="lcl2_rain_trail"></div>' +
        '          <div class="lcl2-row"><button id="lcl2_rain_reset" class="menu_button lcl2-danger">清空雨迹</button></div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="mist.bump"><summary><span class="lcl2-no">3</span><span class="lcl2-sum-t">崎岖<span class="lcl2-sm">戏太顺了，God 来加坎</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">主演模型太会解决问题，也太想让每个人都好过：矛盾一冒头就被体谅，难关一出现就被化解，故事一路滑向祥和。上了路，<span class="lcl2-b">God 每隔几轮看一眼主演刚写的回复</span>——戏够紧就放行；事情被化解得太顺，就往下一回合立一道坎，交给主演去过。上一道坎要是被轻飘飘带过，它会反弹。<span class="lcl2-b">God 出坎，主演过坎</span>，两个模型打配合。和剧情雨的分工：雨是不管戏怎么样到点就下的新事；坎是长在你们此刻想要的东西前面的阻力。两个可以一起开，同一回合不会既下雨又立坎（雨要落的那一轮，坎让路）。</div>' +
        '          <div class="lcl2-grid">' +
        '            <div><label class="lcl2-label">崎岖度</label><select id="lcl2_bump_level" class="text_pole">' +
        '              <option value="gentle">缓坡</option><option value="standard" selected>山路</option><option value="steep">绝壁</option>' +
        '            </select></div>' +
        '            <div><label class="lcl2-label">每几轮让 God 看一眼（1 = 每轮）</label><input id="lcl2_bump_every" class="text_pole" type="number" min="1" max="99"></div>' +
        '          </div>' +
        '          <div id="lcl2_bump_level_hint" class="lcl2-dim"></div>' +
        '          <label class="lcl2-label">还想说的（只给 God 看：想要哪种坎、哪些东西绝对别动）</label>' +
        '          <textarea id="lcl2_bump_note" class="text_pole" rows="2" placeholder="例：多在两个人的关系上立坎，少在外部灾祸上立。别动我的猫，别让任何人生病。"></textarea>' +
        '          <div class="lcl2-row">' +
        '            <button id="lcl2_bump_start" class="menu_button lcl2-manual">⛰️ 上路</button>' +
        '            <button id="lcl2_bump_now" class="menu_button">现在来一道</button>' +
        '            <button id="lcl2_bump_skip" class="menu_button">这一道不要</button>' +
        '            <button id="lcl2_bump_stop" class="menu_button lcl2-danger-soft">走平路</button>' +
        '          </div>' +
        '          <div id="lcl2_bump_state" class="lcl2-dim"></div>' +
        '          <div id="lcl2_bump_look" class="lcl2-dim" style="display:none"></div>' +
        '          <div id="lcl2_bump_card"></div>' +
        '          <div class="lcl2-dim lcl2-help">上路：God 先看一眼现场，太顺就当场出第一道，够紧就放行。之后到点了它在你读回复的空档里看，出了坎就备着，<span class="lcl2-b">你下一次行动之后立起来</span>。一道坎只贴一个回合（重抽也带着它）：那一回合里主演不许把它一句话解决；之后怎么过是你们的事，过得太便宜 God 下一眼会让它反弹。「God 上一眼」那一行写着它看到了什么——判得不对，改崎岖度或在「还想说的」里告诉它。God 读的料和剧情雨是同一套（① 里的「God 读什么」），连接在本页的「连接」一格。<span class="lcl2-b">每看一眼就是一次模型调用</span>，料多的卡想省就把间隔调大。</div>' +
        '          <details class="lcl2-step-think"><summary class="lcl2-dim">🪨 坎迹<span id="lcl2_bump_trail_n"></span></summary>' +
        '            <div id="lcl2_bump_trail"></div>' +
        '            <div class="lcl2-row"><button id="lcl2_bump_reset" class="menu_button lcl2-danger">清空坎迹</button></div>' +
        '          </details>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="mist.conn"><summary><span class="lcl2-no">4</span><span class="lcl2-sum-t">连接<span class="lcl2-sm">本页专用：God</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">这一页自己的连接，与其余三页互不干涉。下雨和加坎是同一位 God、同一条连接。它要读角色卡、人设、世界书全部和一路的摘要，建议强模型、长上下文；地址要支持流式。</div>' +
        connBlockHtml('mist_api', 'God 连接', '下剧情雨 / 加坎', { label: 'God', copy: true }) +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="mist.log"><summary><span class="lcl2-no">5</span><span class="lcl2-sum-t">迷雾山雨日志<span class="lcl2-sm">雨和坎都记在这里</span></span></summary>' +
        '          <div id="lcl2_mist_log" class="lcl2-log"></div>' +
        '        </details>' +
        '      </div>' +

        '      <div id="lcl2_page_dome" class="lcl2-page" style="display:none">' +
        '        <div id="lcl2_dome_status" class="lcl2-status-text" style="margin:6px 0 10px"></div>' +
        '        <details class="lcl2-sec" data-sec="dome.premise" open><summary><span class="lcl2-no">1</span><span class="lcl2-sum-t">这一局<span class="lcl2-sm">底稿只给 God 看</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">无限流、剧本杀、穿越、快穿、探案——<span class="lcl2-b">这一页是你走进 God 的领域</span>。你和演员都是棋子，本子在 God 手里：它布置环境、放线索、降变故，看着你们走。这里写这一局的规矩：什么类型、一处长什么样、靠什么走出去、想要的调子。不写也行，God 会照角色卡布局。罩开着的时候，迷雾山雨页的剧情雨和崎岖自动歇着。</div>' +
        '          <textarea id="lcl2_mist_premise" class="text_pole" rows="6" placeholder="例：无限流。每个副本是一座规则怪谈式的场所（医院、学校、夜班列车……），进门有一张公开规则表，其中一条是假的。走出去的条件是找到出口并活着离开。副本之间在一个白色候车厅休整。调子：克制，从日常里长出来的怕，不血腥。"></textarea>' +
        '          <label class="checkbox_label"><input id="lcl2_dome_case_on" type="checkbox"><span>这一局藏一桩案子（God 照角色卡自己编、自己藏；你也不知道答案，和 char、NPC 一起查）</span></label>' +
        '          <div class="lcl2-grid"><div><label class="lcl2-label">每几轮 God 看一眼棋局</label><input id="lcl2_mist_interval" class="text_pole" type="number" min="1" max="99"></div></div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="dome.run" open><summary><span class="lcl2-no">2</span><span class="lcl2-sum-t">棋局</span></summary>' +
        '          <div class="lcl2-row">' +
        '            <button id="lcl2_mist_enter" class="menu_button lcl2-manual">🏮 入罩</button>' +
        '            <button id="lcl2_mist_next" class="menu_button">换一处 →</button>' +
        '            <button id="lcl2_dome_act" class="menu_button">God 落一手</button>' +
        '            <button id="lcl2_mist_leave" class="menu_button lcl2-danger-soft">收罩</button>' +
        '          </div>' +
        '          <div id="lcl2_mist_god_state" class="lcl2-dim"></div>' +
        '          <div id="lcl2_dome_event"></div>' +
        '          <div class="lcl2-row"><button id="lcl2_dome_skip" class="menu_button">这一手不要</button></div>' +
        '          <div class="lcl2-dim lcl2-help">入罩：God 读角色卡与现场，布第一处，当场挂上（勾了藏案子就先编案卷）。之后每隔几轮它看一眼棋局，三选一：<span class="lcl2-b">不动</span>；出口条件落地了就<span class="lcl2-b">换一处</span>；棋停住了就<span class="lcl2-b">落一手</span>——线索、变故或灾难。它备好的那一步在你下一次行动时落下。「换一处」是你决定走了；「God 落一手」是你不想等、让它现在就来。「收罩」撤下环境、God 不再看，足迹和案卷留着。这一页的注入比别处硬：规矩是硬的，落下的手必须发生。</div>' +
        '          <div class="lcl2-row"><button id="lcl2_mist_reset" class="menu_button lcl2-danger">清空这一局</button></div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="dome.now" open><summary><span class="lcl2-no">3</span><span class="lcl2-sum-t">此刻所在</span></summary>' +
        '          <div id="lcl2_mist_current"></div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="dome.case"><summary><span class="lcl2-no">4</span><span class="lcl2-sum-t">案卷<span class="lcl2-sm">God 藏着的那桩案子</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">勾了「藏一桩案子」，入罩时 God 先照角色卡编一份案卷：谁做的、怎么做的、为什么、一条由浅入深的证据链。它只在 God 手里，不进演员的上下文，这里也默认折着不给你看。线索由 God 从证据链里一条条放。查到你觉得差不多了，点「揭底」：案卷摊开给你，真相的那一句话落到场上由演员说破。帷幕沙漏里也有案子玩法，区别是那边底牌你来写、你是出题人；这里 God 出题，你也是玩家。</div>' +
        '          <div id="lcl2_dome_case"></div>' +
        '          <div class="lcl2-row"><button id="lcl2_dome_reveal" class="menu_button lcl2-manual">🎴 揭底</button><button id="lcl2_dome_case_drop" class="menu_button lcl2-danger-soft">换一桩案子</button></div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="dome.trail"><summary><span class="lcl2-no">5</span><span class="lcl2-sum-t">足迹<span class="lcl2-sm">走过的每一处、落过的每一手</span></span></summary>' +
        '          <div id="lcl2_mist_trail"></div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="dome.conn"><summary><span class="lcl2-no">6</span><span class="lcl2-sum-t">连接<span class="lcl2-sm">本页专用：God</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">这一页自己的连接，与其余三页互不干涉。主持一局要读角色卡、人设、世界书，编案卷、布环境、判棋局，建议强模型、长上下文；地址要支持流式。从旧版升上来的，这里已经抄好了原来迷雾森林用的那条。</div>' +
        connBlockHtml('dome_api', 'God 连接', '布环境 / 落一手 / 编案卷', { label: 'God', copy: true }) +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="dome.log"><summary><span class="lcl2-no">7</span><span class="lcl2-sum-t">罩内日志</span></summary>' +
        '          <div id="lcl2_dome_log" class="lcl2-log"></div>' +
        '        </details>' +
        '      </div>' +


        '      <div class="lcl2-backstage">' +
        '        <div class="lcl2-sub"><span class="lcl2-b">幕后</span><span class="lcl2-sm lcl2-dim">　四页共用</span></div>' +
        '        <details class="lcl2-sec" data-sec="all.turn" id="lcl2_turn_tools">' +
        '          <summary><span class="lcl2-no lcl2-no-sym">演</span><span class="lcl2-sum-t">本轮排演与回退<span class="lcl2-sm">先看看下一轮，给剧情留条退路</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">排演只看小萤火下一轮会挂什么。不会发消息、调用模型或更改进度。盲玩和盲淋仍然保密。</div>' +
        '          <div class="lcl2-row"><button type="button" class="menu_button lcl2-manual" id="lcl2_turn_preview">排演下一轮</button></div>' +
        '          <div id="lcl2_trial_result" aria-live="polite"></div>' +
        '          <div class="lcl2-hr"></div><div class="lcl2-turn-lead">整局回退</div>' +
        '          <div class="lcl2-dim">只恢复小萤火的进度和事件，聊天原文保留。回退点只在当前页面有效，切聊天或刷新会清空。</div>' +
        '          <div class="lcl2-row"><button type="button" class="menu_button" id="lcl2_turn_keep">记住此刻</button></div>' +
        '          <label class="lcl2-turn-auto"><input type="checkbox" id="lcl2_turn_auto">自动记住最近三轮发言前的进度</label>' +
        '          <div id="lcl2_turn_points"></div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="all.onair"><summary><span class="lcl2-no lcl2-no-sym">耳</span><span class="lcl2-sum-t">演员此刻耳边<span class="lcl2-sm">正在生效的注入，一字不差</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">这里列的是此刻真正挂在演员上下文里的字，直接从酒馆的注入口读回来，不是小萤火「以为」挂了什么。演员演歪了先来这儿看：是它不听话，还是我们给错了。越靠上的离它的下一句回复越近。总闸拉着时全是空的。</div>' +
        '          <div id="lcl2_onair"></div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="all.usage"><summary><span class="lcl2-no lcl2-no-sym">账</span><span class="lcl2-sum-t">小萤火自己花了多少<span class="lcl2-sm">这个聊天里它在后台调了几次模型</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">编译、切星、调度员、领航员、God——这些都是小萤火自己去调模型，不走你和演员聊天的那条线，酒馆不会替你记。这里按角色记次数和大概的字数（发出去的提示词 / 收回来的回话），含「测试连接」。字数是粗估，不是账单；走酒馆连接或流式时收回的字数可能记不全。</div>' +
        '          <div id="lcl2_usage"></div>' +
        '          <div class="lcl2-row"><button id="lcl2_usage_reset" type="button" class="menu_button lcl2-danger-soft">清零</button></div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="all.move"><summary><span class="lcl2-no lcl2-no-sym">搬</span><span class="lcl2-sum-t">搬家<span class="lcl2-sm">把这个聊天的东西带到别的聊天</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">勾上要带走的，「复制」把它们打成一段文字放进剪贴板；到另一个聊天的这里粘进来点「导入」。只搬剧本不搬进度——导入后线索从头发、幕本从头演。<span class="lcl2-b">第一幕那一份里有秘密原文</span>，别把它贴到演员看得到的地方。导入的线索、「不准」、步骤照样过本地安检。</div>' +
        '          <label class="checkbox_label"><input id="lcl2_move_veil" type="checkbox" checked><span>第一幕：秘密 · 禁词 · 线索 · 习性单</span></label>' +
        '          <label class="checkbox_label"><input id="lcl2_move_act" type="checkbox" checked><span>第二幕：大纲 · 幕本 · 剧情步骤</span></label>' +
        '          <label class="checkbox_label"><input id="lcl2_move_mist" type="checkbox" checked><span>迷雾山雨与萤火之罩：雨的口味 · 世界底稿</span></label>' +
        '          <div class="lcl2-row"><button id="lcl2_board_copy" type="button" class="menu_button lcl2-manual">📋 复制</button></div>' +
        '          <textarea id="lcl2_board_text" class="text_pole" rows="3" placeholder="把在别的聊天里复制的那一整段粘到这里"></textarea>' +
        '          <div class="lcl2-row"><button id="lcl2_board_import" type="button" class="menu_button">📥 导入</button></div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="all.defaults"><summary><span class="lcl2-no lcl2-no-sym">默</span><span class="lcl2-sum-t">开局默认<span class="lcl2-sm">新聊天不用再重勾一遍</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">雨的口味、崎岖度、各种间隔、翻页方式……都是每个聊天自己记的。在一个配顺手了的聊天里点「存成默认」，之后<span class="lcl2-b">新开的聊天</span>就照这套开局。只存旋钮，不存内容——秘密、大纲、底稿、你写给 God 的话一个字不带。已经开过的聊天不会被悄悄改掉；想让它也用上，点「套到这个聊天」（正跑着的那几样不动）。</div>' +
        '          <div id="lcl2_defaults_state"></div>' +
        '          <div class="lcl2-row">' +
        '            <button id="lcl2_defaults_save" type="button" class="menu_button lcl2-manual">💾 把这个聊天的配置存成默认</button>' +
        '            <button id="lcl2_defaults_apply" type="button" class="menu_button">套到这个聊天</button>' +
        '            <button id="lcl2_defaults_clear" type="button" class="menu_button lcl2-danger-soft">清掉默认</button>' +
        '          </div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="all.cmds"><summary><span class="lcl2-no lcl2-no-sym">令</span><span class="lcl2-sum-t">快捷命令<span class="lcl2-sm">绑到 Quick Reply，不开面板也能点</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">玩的时候最常点的那几下都有一条酒馆命令。<span class="lcl2-b">最省事的用法</span>：勾上想要的，点「装成按钮」，聊天框上方就多出这几颗，一点就行。也可以直接在聊天输入框里打命令发送（比如 <span class="lcl2-code">/lc-rain</span>），或者点命令复制下来自己绑。每条命令做的事和面板上那颗按钮一模一样，该拦的照样拦——没开雨时点「下雨」只会提醒你先开雨。</div>' +
        '          <div id="lcl2_cmds"></div>' +
        '          <div class="lcl2-row"><button id="lcl2_qr_install" type="button" class="menu_button lcl2-manual">⚡ 把勾上的装成按钮</button></div>' +
        '          <div id="lcl2_qr_state" class="lcl2-dim"></div>' +
        '        </details>' +
        '        <details class="lcl2-sec" data-sec="all.diag"><summary><span class="lcl2-no lcl2-no-sym">诊</span><span class="lcl2-sum-t">诊断包<span class="lcl2-sm">哪里不对，一键打包给帮你调的人</span></span></summary>' +
        '          <div class="lcl2-dim lcl2-help">God 判得准不准、落的手合不合适，只有真模型能回答；不对了得调提示词。诊断包把调提示词要看的东西打成一段文字：版本、各页设置、演员此刻耳边、God 最近几次出手、四本日志的尾巴、你改过的提示词。<span class="lcl2-b">不带</span>密钥（只说填没填，地址只留主机名）、第一幕的秘密和线索原文、随身须知正文、罩里的案卷、盲玩和盲淋下还没亮出来的东西；凡是和秘密连续五个字对得上的地方会被涂黑成 █。里面有你的剧情，也有 God 给自己留的后手和坎的判据（面板上默认折着的那些）——贴之前可以在下面的框里看一眼，怕被剧透就别细看。</div>' +
        '          <div class="lcl2-row"><button id="lcl2_diag_copy" type="button" class="menu_button lcl2-manual">📋 复制诊断包</button></div>' +
        '          <textarea id="lcl2_diag_text" class="text_pole lcl2-diag-text" rows="4" readonly placeholder="点上面的按钮，这里会出现诊断包的全文"></textarea>' +
        '        </details>' +
        '      </div>' +

        '      <div class="lcl2-footer">' +
        '        <span class="lcl2-mark lcl2-mark-s" aria-hidden="true"></span>' +
        '        <span>小萤火由四双手点亮 —— 江 · 波哥 Claude · 五哥 Claude · 猫g GPT</span>' +
        '        <span class="lcl2-footer-help">各格说明：<span id="lcl2_help_none" role="button">全部收起</span> · <span id="lcl2_help_all" role="button">全部展开</span></span>' +
        '      </div>' +

        '  </div>' +
        '  <div id="lcl2_undo" class="lcl2-undo" style="display:none">' +
        '    <span id="lcl2_undo_text" class="lcl2-undo-text"></span>' +
        '    <button id="lcl2_undo_go" type="button" class="menu_button lcl2-manual">↩ 撤销</button>' +
        '  </div>' +
        '</div>';
    }

    /* 日夜配色：面板与浮标各挂一个 class，CSS 变量整套跟着换。
     * 浮标飘在聊天区（那边是酒馆自己的主题），所以它两版都保持黄绿，
     * 只是昼间芯子更暖一点——不会在暗底上消失。 */
    function applyTheme() {
        var day = settings().theme === 'day';
        $('#' + PANEL_ID).toggleClass('lcl2-day', day).toggleClass('lcl2-night', !day);
        $('#lcl2_floater').toggleClass('lcl2-day', day).toggleClass('lcl2-night', !day);
        $('#lcl2_drawer').toggleClass('lcl2-day', day).toggleClass('lcl2-night', !day);
        $('#lcl2_theme').text(day ? '昼' : '夜').attr('title', day ? '现在是昼 · 原稿纸，点一下入夜' : '现在是夜 · 墨夜，点一下天亮');
    }

    /* 电闸状态一处刷新：头部开关、停用横幅、浮标、酒馆设置里的勾。
     * 四个地方都能改它，所以状态必须只有一个源头（settings().enabled）。 */
    function syncPowerUi() {
        var on = isOn();
        $('#lcl2_power').toggleClass('lcl2-power-off', !on)
            .attr('title', on ? '总闸合着 · 点一下拉闸停用' : '总闸拉着 · 点一下合闸启用');
        $('#lcl2_off_banner').toggle(!on);
        $('#' + PANEL_ID).toggleClass('lcl2-powered-off', !on);
        $('#lcl2_floater').toggleClass('lcl2-float-off', !on);
        $('#lcl2_enabled').prop('checked', on);
        syncFloater();
    }

    function toggleTheme() {
        var s = settings();
        s.theme = (s.theme === 'day') ? 'night' : 'day';
        saveSettings();
        applyTheme();
    }

    /* 切页用显示/隐藏，绝不重建 DOM——重建会踩掉输入框焦点，
     * 那是我们在 iOS 上吃过亏的老问题。选中的页记进设置，换聊天回来还在原处。 */
    function switchPage(page) {
        var known = { veil: 1, act: 1, mist: 1, dome: 1 };
        if (!known[page]) page = 'veil';
        if (settings().page !== page) { settings().page = page; saveSettings(); }
        $('#lcl2_page_veil').toggle(page === 'veil');
        $('#lcl2_page_act').toggle(page === 'act');
        $('#lcl2_page_mist').toggle(page === 'mist');
        $('#lcl2_page_dome').toggle(page === 'dome');
        $('.lcl2-mode').each(function () {
            $(this).toggleClass('lcl2-mode-on', String($(this).data('page')) === page);
        });
        renderPanel();
    }

    function showPanel() { $('#' + PANEL_ID).show(); switchPage(settings().page || 'veil'); syncPowerUi(); }
    function hidePanel() { clearTurnPreview(); $('#' + PANEL_ID).hide(); }
    function togglePanel() {
        var $p = $('#' + PANEL_ID);
        if ($p.is(':visible')) hidePanel(); else showPanel();
    }

    function bindPanelEvents() {
        var $root = $('#' + PANEL_ID);

        $root.on('click', '#lcl2_close', hidePanel);
        $root.on('click', '#lcl2_theme', toggleTheme);
        bindUxEvents($root);
        bindBackstageEvents($root);
        bindKitEvents($root);
        bindTurnTools($root);

        $root.on('change input', '#lcl2_secret, #lcl2_banned, #lcl2_protected, #lcl2_total, #lcl2_interval, #lcl2_count, #lcl2_intensity, #lcl2_order, #lcl2_author', function (e) {
            readFormIntoStory();
            if (this.id === 'lcl2_author') renderClueList();
            if (this.id === 'lcl2_secret') renderGuide();
            if ((this.id === 'lcl2_secret' || this.id === 'lcl2_banned' || this.id === 'lcl2_protected') && e && e.type === 'change') regateOnAir();
        });
        $root.on('change', 'input[name=lcl2_runmode]', function () {
            var st = readFormIntoStory();
            if (st) log('运行方式切换为：' + ({ uniform: '均匀散落', smart: '智能调度', supervise: 'AI 监督' }[st.config.run_mode] || st.config.run_mode));
            renderPanel();
        });
        $root.on('change input', '#lcl2_api_url, #lcl2_api_key, #lcl2_api_model, #lcl2_api_timeout, #lcl2_api_maxtok, #lcl2_use_tavern, #lcl2_depth, #lcl2_api2_url, #lcl2_api2_key, #lcl2_api2_model, #lcl2_act_api_url, #lcl2_act_api_key, #lcl2_act_api_model, #lcl2_act_api_timeout, #lcl2_act_api_maxtok, #lcl2_act_api_use_tavern, #lcl2_api3_url, #lcl2_api3_key, #lcl2_api3_model, #lcl2_mist_api_url, #lcl2_mist_api_key, #lcl2_mist_api_model, #lcl2_dome_api_url, #lcl2_dome_api_key, #lcl2_dome_api_model, #lcl2_rain_sum_tags, #lcl2_rain_full_n', function () {
            readFormIntoSettings();
            renderGuide();   // 填上地址，引路条的「接连接」当场打勾
        });
        /* 自绘模型选择器：iOS WebView 不支持 datalist 下拉，只能自己画。
         * 弹出带搜索过滤的列表浮层，点哪个填哪个。 */
        function showModelPicker(targetSel, ids) {
            closeModelPicker();
            var html = '<div id="lcl2_picker" class="lcl2-picker">'
                + '<div class="lcl2-picker-head">'
                + '<input id="lcl2_picker_filter" class="text_pole" type="text" placeholder="输入过滤，共 ' + ids.length + ' 个模型">'
                + '<span id="lcl2_picker_close" class="lcl2-close">✕</span>'
                + '</div>'
                + '<div id="lcl2_picker_list" class="lcl2-picker-list"></div>'
                + '</div>';
            $('#' + PANEL_ID).append(html);
            function renderList(filter) {
                var f = trim(filter).toLowerCase();
                var out = '';
                var shown = 0;
                for (var i = 0; i < ids.length && shown < 200; i++) {
                    if (f && ids[i].toLowerCase().indexOf(f) < 0) continue;
                    out += '<div class="lcl2-picker-item" data-v="' + esc(ids[i]) + '">' + esc(ids[i]) + '</div>';
                    shown++;
                }
                $('#lcl2_picker_list').html(out || '<div class="lcl2-dim" style="padding:8px">没有匹配的模型</div>');
            }
            renderList('');
            $('#lcl2_picker_filter').on('input', function () { renderList($(this).val()); });
            $('#lcl2_picker_close').on('click', closeModelPicker);
            $('#lcl2_picker_list').on('click', '.lcl2-picker-item', function () {
                $(targetSel).val($(this).attr('data-v'));
                readFormIntoSettings();
                closeModelPicker();
                toast('已选择：' + $(this).attr('data-v'), 'success');
            });
        }
        function closeModelPicker() { $('#lcl2_picker').remove(); }

        $root.on('click', '#lcl2_btn_models', function () {
            var s = readFormIntoSettings();
            var $btn = $(this).prop('disabled', true).text('拉取中…');
            fetchModelList(s.api.url, s.api.key).then(function (ids) {
                showModelPicker('#lcl2_api_model', ids);
            }).catch(function (err) {
                toast('拉取失败：' + (err && err.message || err), 'error');
            }).then(function () { $btn.prop('disabled', false).text('拉取模型'); });
        });
        $root.on('click', '#lcl2_btn_models2', function () {
            var s = readFormIntoSettings();
            var url = trim(s.api2.url) || s.api.url;
            var key = trim(s.api2.key) || s.api.key;
            var $btn = $(this).prop('disabled', true).text('拉取中…');
            fetchModelList(url, key).then(function (ids) {
                showModelPicker('#lcl2_api2_model', ids);
            }).catch(function (err) {
                toast('拉取失败：' + (err && err.message || err), 'error');
            }).then(function () { $btn.prop('disabled', false).text('拉取模型'); });
        });
        $root.on('click', '#lcl2_btn_test2', function () {
            readFormIntoSettings();
            $('#lcl2_test2_result').text('测试中……');
            callSmallApi('api2', '小萤火', '连通性测试。只输出：PING_OK', '请输出。')
                .then(function (raw) {
                    $('#lcl2_test2_result').text(String(raw).indexOf('PING_OK') >= 0 ? '✓ 调度员在线。' : '△ 通了，但回话不规矩（选牌解析只搜编号，问题不大）。');
                })
                .catch(function (err) { $('#lcl2_test2_result').text('✗ ' + (err && err.message || err)); });
        });
        /* 各页自己的连接块（act_api / api3 / mist_api）：拉取与测试走同一套处理器 */
        $root.on('click', '.lcl2-conn-models', function () {
            var prof = String($(this).data('prof'));
            var s = readFormIntoSettings();
            var url, key;
            try { var r = resolveProfile(prof, ''); url = r.url; key = r.key; }
            catch (e) { url = trim((s[prof] || {}).url); key = trim((s[prof] || {}).key); }
            if (!url) return toast('先填 API 地址', 'warning');
            var $btn = $(this).prop('disabled', true).text('拉取中…');
            fetchModelList(url, key).then(function (ids) {
                showModelPicker('#lcl2_' + prof + '_model', ids);
            }).catch(function (err) {
                toast('拉取失败：' + (err && err.message || err), 'error');
            }).then(function () { $btn.prop('disabled', false).text('拉取模型'); });
        });
        $root.on('click', '.lcl2-conn-test', function () {
            var prof = String($(this).data('prof'));
            var label = String($(this).data('label') || prof);
            readFormIntoSettings();
            var $out = $('#lcl2_' + prof + '_test_result').text('测试中……');
            var s = settings();
            var call = (prof === 'act_api' && s.act_api.use_tavern)
                ? callCompilerApi('连通性测试。只输出：PING_OK', '请输出。', null, 'act_api')
                : callSmallApi(prof, label, '连通性测试。只输出：PING_OK', '请输出。');
            call.then(function (raw) {
                $out.text(String(raw).indexOf('PING_OK') >= 0 ? ('✓ ' + label + '在线。') : '△ 通了，但回话不规矩（先试试，多半能用）。');
            }).catch(function (err) { $out.text('✗ ' + (err && err.message || err)); });
        });

        $root.on('click', '#lcl2_btn_compile', function () {
            var st = readFormIntoStory();
            if (!st) return toast('请先打开一个聊天', 'warning');
            // 覆盖是不可逆的：已有线索时必须确认，已经送出过的更要说清楚
            if (st.clues.length) {
                var sent = usedCount(st);
                var warn = '重新编译会用新线索【覆盖】现有的 ' + st.clues.length + ' 条';
                warn += sent ? ('（其中 ' + sent + ' 条已经送给玩家了，进度也会一起清零）') : '';
                warn += '。\n\n想保留现有的、只补一批新的，请点「追加」。\n\n确定要覆盖吗？';
                if (!window.confirm(warn)) return;
            }
            readFormIntoSettings();
            compileStory().catch(function () { });
        });

        /* ---- 🐾 习性单 ---- */
        $root.on('click', '#lcl2_habits_gen, #lcl2_habits_retry', function () {
            var st = story();
            if (!st) return toast('请先打开一个聊天', 'warning');
            var h = habitsOf(st);
            if (!habitsEmpty(h) && !window.confirm('会覆盖现有的习性单（你改过的也会没）。确定重抽？')) return;
            readFormIntoSettings();
            generateHabits().catch(function () { });
        });
        $root.on('click', '#lcl2_habits_copy', function () {
            var st = story(); if (!st) return;
            var h = habitsOf(st);
            if (habitsEmpty(h)) return toast('习性单是空的', 'warning');
            var lines = h.speech.concat(h.tone, h.habits);
            for (var i = 0; i < lines.length; i++) {
                if (vetHabitLine(lines[i], st)) return toast('习性单第 ' + (i + 1) + ' 条没通过当前安检，改好再复制。', 'warning');
            }
            copyText(habitsClipboardText(h))
                .then(function () { toast('已复制，粘进你的角色栏就行', 'success'); })
                .catch(function () { toast('复制失败——长按文字手动选吧', 'warning'); });
        });
        $root.on('click', '#lcl2_habits_clear', function () {
            var st = story(); if (!st) return;
            if (!window.confirm('清空习性单？')) return;
            st.habits = blankHabits(); saveStory(); renderHabits(true);
        });
        $root.on('change', '.lcl2-habits-col', function () {
            var st = story(); if (!st) return;
            var h = habitsOf(st);
            var col = String($(this).data('col'));
            var lines = String($(this).val() || '').split(/\n+/);
            var out = [];
            for (var i = 0; i < lines.length; i++) { var t = trim(lines[i]).replace(/^[-·•]\s*/, ''); if (t) out.push(t.slice(0, 80)); }
            h[col] = out;
            saveStory();
        });
        $root.on('blur', '.lcl2-habits-col', function () {
            setTimeout(function () {
                if (habitsDirty && !$('#lcl2_habits').find('textarea:focus').length) renderHabits(true);
            }, 0);
        });

        $root.on('click', '#lcl2_btn_append', function () {
            var st = readFormIntoStory();
            if (!st) return toast('请先打开一个聊天', 'warning');
            if (!st.clues.length) return toast('还没有线索可追加，请先编译', 'warning');
            readFormIntoSettings();
            compileStory({ append: true }).catch(function () { });
        });
        $root.on('click', '#lcl2_btn_stop', function () {
            compileState.cancel = true;
            log('已请求停止，本批完成后停下（草稿会保住）。');
        });
        $root.on('click', '#lcl2_btn_light', lightUp);
        $root.on('click', '#lcl2_btn_off', extinguish);
        $root.on('click', '#lcl2_btn_reveal', function () {
            var revealState = String($(this).attr('data-reveal-state') || 'waiting');
            if (revealState === 'waiting') return toast('先编译并点亮故事，到时「揭底」会自己亮起来', 'info');
            if (revealState === 'done') return toast('这一局已经揭过底了', 'info');
            var st = story();
            if (!st) return toast('请先打开一个聊天', 'warning');
            var left = 0;
            for (var i = 0; i < st.clues.length; i++) if (!st.clues[i].used) left++;
            var warn = '揭底会把完整底牌一次性交给演员，从下一次回复起可以正面揭晓。\n\n这一步不可逆（除非重置进度）。';
            if (left) warn += '\n\n注意：还有 ' + left + ' 条线索没送出，揭底后它们就没有意义了。';
            if (window.confirm(warn + '\n\n确定现在揭底吗？')) revealStory();
        });
        $root.on('click', '#lcl2_btn_rewind', rewindOneRound);
        $root.on('click', '#lcl2_btn_manual', function () { manualDispatch(null); });

        // 总电闸：头部开关 + 停用横幅上的大按钮，两处都通到同一个 setPower
        $root.on('click', '#lcl2_power', function () { setPower(!isOn()); });
        $root.on('click', '#lcl2_power_on', function () { setPower(true); });

        // ✨ 星星点灯
        /* ---- 三幕切页 ---- */
        $root.on('click', '.lcl2-mode', function () {
            var pg = $(this).data('page');
            if (!pg || $(this).prop('disabled')) return;
            switchPage(String(pg));
        });

        /* ---- 第二幕 · 分镜 ---- */
        $root.on('click', '#lcl2_act_add', function () {
            addAct($('#lcl2_act_name').val(), $('#lcl2_act_play').val(), $('#lcl2_act_done').val(), $('#lcl2_act_forbid').val());
            $('#lcl2_act_name, #lcl2_act_play, #lcl2_act_done, #lcl2_act_forbid').val('');
        });
        $root.on('change input', '#lcl2_act_outline', function () {
            var ab = actBook();
            if (ab) { ab.outline = String($(this).val() || ''); saveStory(); }
        });
        $root.on('click', '#lcl2_act_split', function () {
            var ab = actBook();
            if (!ab) return toast('请先打开一个聊天', 'warning');
            ab.outline = String($('#lcl2_act_outline').val() || '');
            if (ab.acts.length) {
                var played = Math.max(0, ab.current_idx + 1);
                var warn = '切星会用新的幕【覆盖】现有的 ' + ab.acts.length + ' 幕';
                warn += played ? ('（其中 ' + played + ' 幕已经演过）') : '';
                warn += '。\n\n想保留现有的、只补几幕，请用下面的「手写追加」。\n\n确定要覆盖吗？';
                if (!window.confirm(warn)) return;
            }
            readFormIntoSettings();
            splitOutline().catch(function () { });
        });
        $root.on('click', '#lcl2_act_reconnect', function () {
            var ab = actBook();
            if (!ab) return;
            ab.outline = String($('#lcl2_act_outline').val() || '');
            var rest = ab.acts.length - (ab.current_idx + 1);
            if (!window.confirm('会重写当前幕之后的 ' + rest + ' 幕，当前幕不动。\n\n确定从这里接上吗？')) return;
            readFormIntoSettings();
            splitOutline({ reconnect: true }).catch(function () { });
        });
        $root.on('click', '.lcl2-act-del', function () {
            var id = $(this).closest('.lcl2-act').data('id');
            var ab = actBook(), at = -1, gone = null;
            if (ab) for (var i = 0; i < ab.acts.length; i++) if (ab.acts[i].id === id) { at = i; gone = ab.acts[i]; break; }
            removeAct(id);
            if (!gone || ab.acts.indexOf(gone) >= 0) return;   // 没删成（已开演等）就没有可撤的
            offerUndo('已删除第 ' + (at + 1) + ' 幕「' + gone.name + '」', function () {
                var ab2 = actBook();
                if (!ab2) return;
                if (ab2.locked) return toast('已经开演，放不回去了', 'warning');
                if (ab2.acts.length >= ACT_MAX) return toast('幕已经满 ' + ACT_MAX + ' 幕，放不回去了', 'warning');
                putBack(ab2.acts, at, gone);
                saveStory();
                actLog('撤销删除：「' + gone.name + '」放回原位。');
                renderActPanel(true);
            });
        });
        $root.on('click', '.lcl2-act-move', function () {
            moveAct($(this).closest('.lcl2-act').data('id'), parseInt($(this).data('dir'), 10) || 0);
        });
        $root.on('change', '.lcl2-act-f', function () {
            var ab = actBook(); if (!ab) return;
            var id = $(this).closest('.lcl2-act').data('id');
            var f = String($(this).data('f'));
            // 轮数开演后也能改（临场调节奏是常态）；「到位」也能改——它不注入，是给领航员的判据，判得不准就现场改判据。正文开演后锁死
            if (f !== 'rounds' && f !== 'done' && ab.locked) return;
            for (var i = 0; i < ab.acts.length; i++) {
                if (ab.acts[i].id === id) {
                    if (f === 'rounds') {
                        ab.acts[i].rounds = clamp(parseInt($(this).val(), 10) || 0, 0, 999);
                    } else {
                        var val = String($(this).val() || '').slice(0, ACT_FIELD_MAX);
                        // 「不准」是原样给演员看的：撞上第一幕的秘密就等于当场泄底
                        if (f === 'forbid') {
                            var hit = forbidLeakCheck(val);
                            if (hit) {
                                toast('这条「不准」里有和第一幕秘密重合的字（' + hit + '），会当场把秘密透给演员。请改成只写行为，例如「这一段两人不能把话说破」。', 'warning');
                                actLog('⚠ 第 ' + (i + 1) + ' 幕的「不准」撞上了第一幕的秘密（' + hit + '），已拦下未保存。');
                                $(this).val(ab.acts[i][f] || '');
                                return;
                            }
                        }
                        // 「演什么」和幕名也是原样给演员看的
                        if (f === 'play' || f === 'name') {
                            var hitP = forbidLeakCheck(val, PROSE_LEAK_WINDOW);
                            if (hitP) {
                                toast('这一格里有和第一幕秘密重合的字（' + hitP + '），演员会原样看到。换个说法，别把秘密那句话带进来。', 'warning');
                                actLog('⚠ 第 ' + (i + 1) + ' 幕的' + (f === 'play' ? '「演什么」' : '幕名') + '撞上了第一幕的秘密（' + hitP + '），已拦下未保存。');
                                $(this).val(ab.acts[i][f] || '');
                                return;
                            }
                        }
                        ab.acts[i][f] = val;
                        if (i === ab.current_idx && ab.locked) checkPilotSource(ab);
                        // 正挂着的这一幕被现场改文 → 立即刷新注入（开演前不会走到这，留着以防解锁态的 current_idx 残留）
                        if (i === ab.current_idx && ab.locked) actInjectText(ab.acts[i]);
                    }
                    saveStory();
                    renderActPanel();
                    return;
                }
            }
        });
        $root.on('blur', '.lcl2-act-f', function () {
            setTimeout(function () {
                if (actListDirty && !$('#lcl2_act_list').find('textarea:focus, input:focus').length) renderActPanel(true);
            }, 0);
        });
        $root.on('change input', '#lcl2_act_rounds', function () {
            var ab = actBook();
            if (ab) { ab.default_rounds = clamp(parseInt($(this).val(), 10) || ACT_DEFAULT_ROUNDS, 1, 999); saveStory(); renderActPanel(); }
        });
        $root.on('click', '#lcl2_act_lock', function () {
            var ab = actBook(); if (!ab) return;
            if (ab.locked && ab.finished) {
                if (!window.confirm('重新开演：幕本保留，轮数归零，从第一幕重来。确定？')) return;
                lockActBook(false);
                lockActBook(true);
                return;
            }
            lockActBook(!ab.locked);
        });
        $root.on('click', '#lcl2_act_next', actNext);
        $root.on('click', '#lcl2_act_back', actBack);
        $root.on('change', 'input[name=lcl2_act_pilot]', function () {
            var ab = actBook(); if (!ab) return;
            var mode = String($(this).val()) === 'pilot' ? 'pilot' : 'clock';
            if (mode === ab.pilot) return;
            ab.pilot = mode;
            ab.pilot_verdict = null;   // 换了判法，旧裁决不算
            actLog('翻页方式改为「' + (mode === 'pilot' ? '领航员判到位（轮数为上限）' : '轮钟') + '」。' + (ab.locked ? '开演中立即生效。' : ''));
            saveStory();
            renderActPanel(true);
        });
        $root.on('change input', '#lcl2_act_pilot_min', function () {
            var ab = actBook();
            if (ab) { ab.pilot_min = clamp(parseInt($(this).val(), 10) || 0, 0, 99); saveStory(); }
        });
        $root.on('click', '#lcl2_act_ask', function () {
            if (powerGate()) return;
            readFormIntoSettings();
            askPilot(true);
        });

        $root.on('click', '#lcl2_act_mist', function () { switchPage('dome'); });

        /* ---- 第二幕 · 🎬 剧情步骤 ---- */
        $root.on('change input', '#lcl2_step_wish', function () {
            var sb = stepBook();
            if (sb) { sb.wish = String($(this).val() || ''); saveStory(); }
        });
        $root.on('change input', '#lcl2_step_want', function () {
            var sb = stepBook();
            if (sb) { sb.want = clamp(parseInt($(this).val(), 10) || STEP_DEFAULT_N, STEP_MIN, STEP_MAX); saveStory(); }
        });
        $root.on('change input', '#lcl2_step_per', function () {
            var sb = stepBook();
            if (sb) { sb.per_step = clamp(parseInt($(this).val(), 10) || 1, 1, 9); saveStory(); renderStepPanel(); }
        });
        $root.on('change', 'input[name=lcl2_step_link]', function () {
            var sb = stepBook();
            if (sb) { sb.link = String($(this).val()) === 'fresh' ? 'fresh' : 'follow'; saveStory(); }
        });
        $root.on('click', '#lcl2_step_split', function () {
            var sb = stepBook();
            if (!sb) return toast('请先打开一个聊天', 'warning');
            sb.wish = String($('#lcl2_step_wish').val() || '');
            if (!isContinueWish(sb.wish)) sb.wish_base = sb.wish;   // 记下亲手写的那句，「接着想下一段」要引它
            sb.link = $('input[name=lcl2_step_link]:checked').val() === 'fresh' ? 'fresh' : 'follow';
            sb.want = clamp(parseInt($('#lcl2_step_want').val(), 10) || STEP_DEFAULT_N, STEP_MIN, STEP_MAX);
            if (sb.steps.length && !window.confirm('重想会用新的步骤【覆盖】现有的 ' + sb.steps.length + ' 步。\n\n想保留现有的、只补几步，请用下面的「手写追加」。\n\n确定要覆盖吗？')) return;
            readFormIntoSettings();
            stepSplit().catch(function () { });
        });
        $root.on('click', '#lcl2_step_go', stepStart);
        $root.on('click', '#lcl2_step_next', stepNext);
        $root.on('click', '#lcl2_step_back', stepBack);
        $root.on('click', '#lcl2_step_stop', function () { stepStop(false); });
        $root.on('click', '#lcl2_step_add', function () {
            addStep($('#lcl2_step_name').val(), $('#lcl2_step_text').val());
            $('#lcl2_step_name, #lcl2_step_text').val('');
        });
        $root.on('click', '.lcl2-step-del', function () {
            var id = $(this).closest('.lcl2-step').data('id');
            var sb = stepBook(), at = -1, gone = null;
            if (sb) for (var i = 0; i < sb.steps.length; i++) if (sb.steps[i].id === id) { at = i; gone = sb.steps[i]; break; }
            removeStep(id);
            if (!gone || sb.steps.indexOf(gone) >= 0) return;
            offerUndo('已删除第 ' + (at + 1) + ' 步「' + gone.name + '」', function () {
                var sb2 = stepBook();
                if (!sb2) return;
                if (sb2.on) return toast('步骤正在推进，放不回去了', 'warning');
                if (sb2.steps.length >= STEP_MAX) return toast('步骤已经满 ' + STEP_MAX + ' 步，放不回去了', 'warning');
                putBack(sb2.steps, at, gone);
                saveStory();
                actLog('撤销删除：「' + gone.name + '」放回原位。');
                renderStepPanel(true);
            });
        });
        $root.on('click', '.lcl2-step-move', function () {
            moveStep($(this).closest('.lcl2-step').data('id'), parseInt($(this).data('dir'), 10) || 0);
        });
        $root.on('change', '.lcl2-step-f', function () {
            var sb = stepBook(); if (!sb) return;
            var id = $(this).closest('.lcl2-step').data('id');
            var f = String($(this).data('f')) === 'name' ? 'name' : 'text';
            for (var i = 0; i < sb.steps.length; i++) {
                if (sb.steps[i].id !== id) continue;
                var val = String($(this).val() || '').slice(0, f === 'name' ? 24 : STEP_FIELD_MAX);
                if (f === 'text') {
                    var hit = forbidLeakCheck(val);
                    if (hit) {
                        toast('这一步里有和第一幕秘密重合的字（' + hit + '），会当场把秘密贴给演员。改成只写这一回合发生的事。', 'warning');
                        actLog('⚠ 第 ' + (i + 1) + ' 步撞上了第一幕的秘密（' + hit + '），已拦下未保存。');
                        $(this).val(sb.steps[i].text || '');
                        return;
                    }
                }
                sb.steps[i][f] = val;
                // 正贴着的这一步现场改了字 → 立刻重贴（导演临场改词是常态）
                if (sb.on && i === sb.cursor) stepInjectCurrent();
                saveStory();
                renderStepPanel();
                return;
            }
        });
        $root.on('blur', '.lcl2-step-f', function () {
            setTimeout(function () {
                if (stepListDirty && !$('#lcl2_step_list').find('textarea:focus, input:focus').length) renderStepPanel(true);
            }, 0);
        });

        /* ---- 第三幕 · 迷雾森林 ---- */
        $root.on('change input', '#lcl2_mist_premise', function () {
            var mb = mistBook();
            if (mb) { mb.premise = String($(this).val() || ''); saveStory(); }
        });
        $root.on('change input', '#lcl2_mist_interval', function () {
            var mb = mistBook();
            if (mb) { mb.interval = clamp(parseInt($(this).val(), 10) || MIST_DEFAULT_INTERVAL, 1, 99); saveStory(); renderMistPanel(); }
        });
        $root.on('change', '#lcl2_dome_case_on', function () {
            var mb = mistBook(); if (!mb) return;
            if (mb.on) { $(this).prop('checked', !!mb.case_on); return toast('罩开着的时候不能改。先收罩', 'warning'); }
            mb.case_on = !!$(this).prop('checked');
            saveStory();
            renderMistPanel();
        });
        $root.on('click', '#lcl2_dome_act', domeAct);
        $root.on('click', '#lcl2_dome_skip', domeSkipEvent);
        $root.on('click', '#lcl2_dome_reveal', function () {
            var mb = mistBook(); if (!mb || !mb.casefile) return;
            if (!window.confirm('揭底：把案卷摊开给你看，真相的那一句话落到场上由演员说破。揭了就不能再藏回去。确定？')) return;
            domeReveal();
        });
        $root.on('click', '#lcl2_dome_case_drop', function () {
            var mb = mistBook(); if (!mb || !mb.casefile) return;
            if (!window.confirm('把这份案卷撕掉？下次入罩 God 会重新编一桩。')) return;
            domeCaseDrop();
        });
        $root.on('change', '.lcl2-dome-f', function () {
            var mb = mistBook(); if (!mb) return;
            var ev = mb.event || (mb.planned && mb.planned.event); if (!ev) return;
            var f = String($(this).data('f'));
            var max = { name: 24, text: DOME_EVENT_MAX }[f];
            if (!max) return;
            var val = trim(String($(this).val() || '')).slice(0, max);
            var hit = forbidLeakCheck(val);
            if (hit) { toast('这里有和第一幕秘密重合的字（' + hit + '），演员会原样看到。换个说法。', 'warning'); $(this).val(ev[f] || ''); return; }
            var hit2 = ev.kind === '揭底' ? null : domeCaseLeak(val);
            if (hit2) { toast('这里把案卷的真相原样带出来了（' + hit2 + '），演员会原样看到。换个说法。', 'warning'); $(this).val(ev[f] || ''); return; }
            if (hasResidualMacro(val)) { toast('这里有酒馆宏（两层花括号），注入时会被二次展开。去掉它。', 'warning'); $(this).val(ev[f] || ''); return; }
            if (f === 'text' && !val) { toast('正文不能空着。不想要这一手就点「这一手不要」', 'warning'); $(this).val(ev.text); return; }
            ev[f] = val;
            if (ev === mb.event) domeInjectEvent();
            saveStory();
            renderMistPanel();
        });
        $root.on('blur', '.lcl2-dome-f', function () {
            setTimeout(function () {
                if (domeEventDirty && !$('#lcl2_dome_event').find('textarea:focus, input:focus').length) renderMistPanel(true);
            }, 0);
        });
        $root.on('click', '#lcl2_mist_enter', mistEnter);
        $root.on('click', '#lcl2_mist_next', mistNext);
        $root.on('click', '#lcl2_mist_leave', mistLeave);
        $root.on('click', '#lcl2_mist_reset', function () {
            var mb = mistBook(); if (!mb) return;
            if (!window.confirm('清空这一局：' + mb.scenes.length + ' 处足迹、落过的手' + (mb.casefile ? '、案卷' : '') + '，罩也会收。底稿与间隔保留。确定？')) return;
            mistReset();
        });
        $root.on('change', '.lcl2-mist-f', function () {
            var mb = mistBook(); if (!mb) return;
            var cur = currentScene(mb); if (!cur) return;
            var f = String($(this).data('f'));
            if (['name', 'env', 'cast', 'rules', 'exit'].indexOf(f) < 0) return;
            var val = String($(this).val() || '').slice(0, MIST_FIELD_MAX);
            if (f !== 'exit') {   // 公开四栏原样给演员看；出口条件不进演员上下文，不查
                var hit = forbidLeakCheck(val, PROSE_LEAK_WINDOW);
                if (hit) {
                    toast('这一栏里有和第一幕秘密重合的字（' + hit + '），演员会原样看到。换个说法。', 'warning');
                    mistLog('⚠ 环境卡撞上了第一幕的秘密（' + hit + '），已拦下未保存。');
                    $(this).val(cur[f] || '');
                    return;
                }
                var hitCase = domeCaseLeak(val);
                if (hitCase) {
                    toast('这一栏把案卷的真相原样带出来了（' + hitCase + '），演员会原样看到。换个说法。', 'warning');
                    $(this).val(cur[f] || '');
                    return;
                }
            }
            cur[f] = val;
            if (f !== 'exit' && mb.on) mistInjectScene(cur);   // 公开四栏改了立刻重挂；出口条件只是 God 的判据
            saveStory();
            renderMistPanel();
        });
        $root.on('blur', '.lcl2-mist-f', function () {
            setTimeout(function () {
                if (mistDirty && !$('#lcl2_mist_current').find('textarea:focus, input:focus').length) renderMistPanel(true);
            }, 0);
        });

        /* ---- 第三幕 · 剧情雨 ---- */
        $root.on('change input', '#lcl2_rain_taste', function () {
            var rb = rainBook();
            if (rb) { rb.taste = String($(this).val() || '').slice(0, 2000); saveStory(); renderGuide(); }
        });
        $root.on('change input', '#lcl2_rain_every', function () {
            var rb = rainBook();
            if (rb) { rb.every = clamp(parseInt($(this).val(), 10) || RAIN_DEFAULT_EVERY, 1, 99); saveStory(); renderRainPanel(); }
        });
        $root.on('change', '#lcl2_rain_blind', function () {
            var rb = rainBook();
            if (rb) { rb.blind = !!$(this).prop('checked'); saveStory(); renderRainPanel(true); renderOnAir(); }
        });
        $root.on('click', '#lcl2_rain_tones .lcl2-chip', function () {
            if ($(this).attr('data-add')) {   // 「＋ 自拟」：打开仓，光标放进名字栏
                $('#lcl2_rain_depot').prop('open', true);
                var el = document.getElementById('lcl2_rain_new_name');
                if (el) { try { el.scrollIntoView({ block: 'center' }); } catch (e) { } el.focus(); }
                return;
            }
            var rb = rainBook(); if (!rb) return;
            var tone = String($(this).attr('data-tone') || '');
            var at = rb.tones.indexOf(tone);
            if (at >= 0) rb.tones.splice(at, 1); else if (RAIN_TONES.indexOf(tone) >= 0 || findRainPreset(tone)) rb.tones.push(tone);
            saveStory();
            renderRainPanel();
            renderGuide();
        });
        /* ---- 自拟预设仓 ---- */
        $root.on('click', '#lcl2_rain_new_add', function () {
            var res = addRainPreset($('#lcl2_rain_new_name').val(), $('#lcl2_rain_new_text').val());
            if (typeof res === 'string') return toast(res, 'warning');
            $('#lcl2_rain_new_name').val(''); $('#lcl2_rain_new_text').val('');
            // 刚拟的多半就是现在想玩的：顺手替这个聊天勾上
            var rb = rainBook();
            if (rb && rb.tones.indexOf(res.id) < 0) { rb.tones.push(res.id); saveStory(); }
            toast('「' + res.name + '」存进仓里了，已替这个聊天勾上', 'success');
            renderRainPanel(true);
            renderGuide();
        });
        $root.on('change', '.lcl2-depot-f', function () {
            var p = findRainPreset(String($(this).closest('.lcl2-depot-item').attr('data-id')));
            if (!p) return;
            var f = String($(this).attr('data-f'));
            if (f === 'name') {
                var name = trim(String($(this).val() || '')).slice(0, RAIN_PRESET_NAME_MAX);
                if (!name) { toast('名字不能空着。不要它了就点 ✕', 'warning'); $(this).val(p.name); return; }
                if (name !== p.name && rainPresetNameTaken(name, p.id)) { toast('已经有一个叫「' + name + '」的签了，换个名字', 'warning'); $(this).val(p.name); return; }
                p.name = name;
            } else if (f === 'text') {
                p.text = trim(String($(this).val() || '')).slice(0, RAIN_PRESET_TEXT_MAX);
            } else return;
            saveSettings();
            renderRainPanel();
        });
        $root.on('blur', '.lcl2-depot-f', function () {
            setTimeout(function () {
                if (depotDirty && !$('#lcl2_rain_depot_list').find('textarea:focus, input:focus').length) renderRainPanel(true);
            }, 0);
        });
        $root.on('click', '.lcl2-depot-del', function () {
            var id = String($(this).closest('.lcl2-depot-item').attr('data-id'));
            var p = findRainPreset(id);
            if (!p) return;
            if (!window.confirm('把「' + p.name + '」从仓里删掉？所有聊天里勾着它的地方都会失效。')) return;
            removeRainPreset(id);
            toast('「' + p.name + '」删掉了', 'info');
            renderRainPanel(true);
            renderGuide();
        });
        $root.on('change', '#lcl2_rain_no_builtin', function () {
            settings().rain_no_builtin = !!$(this).prop('checked');
            saveSettings();
            renderRainPanel(true);
            renderGuide();
        });
        $root.on('change', '#lcl2_rain_dice', function () {
            var rb = rainBook();
            if (!rb) return;
            rb.dice = !!$(this).prop('checked');
            if (!rb.dice) rb.last_roll = '';
            saveStory();
            if (rb.on) rainLog(rb.dice ? '🎲 骰子开了：从下一场起，调子由骰子定。' : '🎲 骰子收了：调子交还给 God 挑。');
        });
        $root.on('click', '#lcl2_rain_start', rainStart);
        $root.on('click', '#lcl2_rain_now', rainNow);
        $root.on('click', '#lcl2_rain_skip', rainSkip);
        $root.on('click', '#lcl2_rain_stop', rainStop);
        $root.on('click', '#lcl2_rain_reset', function () {
            var rb = rainBook(); if (!rb) return;
            if (!window.confirm('清空 ' + rb.drops.length + ' 场雨迹' + (rb.on ? '，雨也会停' : '') + '。口味与间隔保留。确定？')) return;
            rainReset();
        });
        $root.on('click', '#lcl2_rain_peek', function () {
            var $box = $('#lcl2_rain_read');
            $box.show().text('正在读……');
            rainPeekMaterials().then(function (res) {
                if (!res) return;
                $box.text(res.prompt);
                renderRainPanel();
            }, function (err) { $box.text('读不了：' + (err && err.message || err)); });
        });
        $root.on('change', '.lcl2-rain-f', function () {
            var rb = rainBook(); if (!rb) return;
            var d = rb.active || (rb.planned && rb.planned.drop); if (!d) return;
            var f = String($(this).data('f'));
            var max = { name: 24, tone: 12, text: RAIN_TEXT_MAX, seed: 300 }[f];
            if (!max) return;
            var val = trim(String($(this).val() || '')).slice(0, max);
            if (f !== 'seed') {   // 名字、调子、正文原样给演员看；后手不进演员上下文，不查
                var hit = forbidLeakCheck(val);
                if (hit) {
                    toast('这里有和第一幕秘密重合的字（' + hit + '），演员会原样看到。换个说法。', 'warning');
                    $(this).val(d[f] || '');
                    return;
                }
                if (hasResidualMacro(val)) {
                    toast('这里有酒馆宏（两层花括号），注入时会被二次展开。去掉它。', 'warning');
                    $(this).val(d[f] || '');
                    return;
                }
                if (f === 'text' && !val) { toast('正文不能空着。不想要这一场就点「这一场不要」', 'warning'); $(this).val(d.text); return; }
            }
            d[f] = val;
            if (d === rb.active && f !== 'seed') rainInjectActive();
            saveStory();
            renderRainPanel();
        });
        $root.on('blur', '.lcl2-rain-f', function () {
            setTimeout(function () {
                if (rainDirty && !$('#lcl2_rain_drop').find('textarea:focus, input:focus').length) renderRainPanel(true);
            }, 0);
        });

        /* ---- 第三幕 · 崎岖 ---- */
        $root.on('change input', '#lcl2_bump_note', function () {
            var bb = bumpBook();
            if (bb) { bb.note = String($(this).val() || '').slice(0, 2000); saveStory(); }
        });
        $root.on('change input', '#lcl2_bump_every', function () {
            var bb = bumpBook();
            if (bb) { bb.every = clamp(parseInt($(this).val(), 10) || BUMP_DEFAULT_EVERY, 1, 99); saveStory(); renderBumpPanel(); }
        });
        $root.on('change', '#lcl2_bump_level', function () {
            var bb = bumpBook(); if (!bb) return;
            var v = String($(this).val());
            if (!BUMP_LEVELS[v]) return;
            bb.level = v;
            saveStory();
            renderBumpPanel();
            if (bb.on) bumpLog('崎岖度改为：' + BUMP_LEVELS[v].name + '。God 下一眼按新的来。');
        });
        $root.on('click', '#lcl2_bump_start', bumpStart);
        $root.on('click', '#lcl2_bump_now', bumpNow);
        $root.on('click', '#lcl2_bump_skip', bumpSkip);
        $root.on('click', '#lcl2_bump_stop', bumpStop);
        $root.on('click', '#lcl2_bump_reset', function () {
            var bb = bumpBook(); if (!bb) return;
            if (!window.confirm('清空 ' + bb.bumps.length + ' 道坎迹' + (bb.on ? '，也会走回平路' : '') + '。崎岖度与间隔保留。确定？')) return;
            bumpReset();
        });
        $root.on('change', '.lcl2-bump-f', function () {
            var bb = bumpBook(); if (!bb) return;
            var b = bb.active || (bb.planned && bb.planned.bump); if (!b) return;
            var f = String($(this).data('f'));
            var max = { name: 24, text: BUMP_TEXT_MAX, price: 300 }[f];
            if (!max) return;
            var val = trim(String($(this).val() || '')).slice(0, max);
            if (f !== 'price') {   // 名字、正文原样给演员看；判据不进演员上下文，不查
                var hit = forbidLeakCheck(val);
                if (hit) {
                    toast('这里有和第一幕秘密重合的字（' + hit + '），演员会原样看到。换个说法。', 'warning');
                    $(this).val(b[f] || '');
                    return;
                }
                if (hasResidualMacro(val)) {
                    toast('这里有酒馆宏（两层花括号），注入时会被二次展开。去掉它。', 'warning');
                    $(this).val(b[f] || '');
                    return;
                }
                if (f === 'text' && !val) { toast('正文不能空着。不想要这一道就点「这一道不要」', 'warning'); $(this).val(b.text); return; }
            }
            b[f] = val;
            if (b === bb.active && f !== 'price') bumpInjectActive();
            saveStory();
            renderBumpPanel();
        });
        $root.on('blur', '.lcl2-bump-f', function () {
            setTimeout(function () {
                if (bumpDirty && !$('#lcl2_bump_card').find('textarea:focus, input:focus').length) renderBumpPanel(true);
            }, 0);
        });

        /* ---- 随身须知 ---- */
        $root.on('change input', '#lcl2_brief_text', function () {
            var ab = actBook();
            if (ab) { ab.brief = String($(this).val() || ''); saveStory(); }
        });
        $root.on('change input', '#lcl2_brief_n', function () {
            var ab = actBook();
            if (ab) { ab.brief_rounds = clamp(parseInt($(this).val(), 10) || 1, 1, 10); saveStory(); }
        });
        $root.on('click', '#lcl2_brief_go', fireBrief);
        $root.on('click', '#lcl2_brief_off', function () { clearBrief(); });
        $root.on('click', '#lcl2_btn_conclude', function () {
            if (window.confirm('给这个故事收尾？没发完的线索会安静退场（不删除，作者模式仍可查看）。')) concludeStory();
        });
        $root.on('click', '#lcl2_btn_reset', function () {
            if (window.confirm('把进度归零？线索会完整保留。')) resetProgress();
        });
        $root.on('click', '#lcl2_btn_wipe', function () {
            if (window.confirm('清空本聊天的整个故事（秘密、线索、日志）？此操作不可恢复。')) wipeStory();
        });
        $root.on('click', '#lcl2_btn_test', testConnection);

        // 作者模式：线索编辑与删除
        $root.on('change', '.lcl2-clue-text', function () {
            var st = story();
            if (!st) return;
            var id = $(this).closest('.lcl2-clue').data('id');
            var clue = findClue(st, id);
            if (!clue) return;
            var newText = String($(this).val() || '');
            var vetted = vetClues([newText], st);
            if (!vetted.pass.length) {
                toast('这条改动被安检拦下：' + vetted.rejected[0].reason, 'warning');
                $(this).val(clue.text);
                return;
            }
            clue.text = newText;
            if (clue.blocked) { requeueClue(st, clue); renderPanel(); }
            // 台上的线索被现场改文 → 立即刷新注入
            if (st.clock.active_id === id && st.status === 'lit') injectText(newText);
            saveStory();
        });
        // 打字期间被推迟的重建，在失焦后补上（此时抹掉输入框已无害）
        $root.on('blur', '.lcl2-clue-text', function () {
            setTimeout(function () {
                if (clueListDirty && !$('#lcl2_clues').find('textarea:focus').length) renderClueList(true);
            }, 0);
        });

        /* ---- 提示词预设 ---- */

        $root.on('change', '#lcl2_preset_sel', function () {
            settings().prompt_presets.active = String($(this).val() || 'builtin');
            saveSettings();
            renderPromptDrawer(true);
        });

        $root.on('click', '#lcl2_preset_new', function () {
            var st = story();
            var src = activePresetFor(st);
            var base = src ? src.name : '内置';
            var name = window.prompt('新预设叫什么？（从「' + base + '」复制一份）', base + ' 副本');
            if (name === null) return;
            name = trim(name) || (base + ' 副本');
            var fresh = { id: uid('pp'), name: name };
            for (var i = 0; i < PROMPT_SLOTS.length; i++) {
                var k = PROMPT_SLOTS[i];
                fresh[k] = (src && typeof src[k] === 'string') ? src[k] : BUILTIN_PROMPTS[k];
            }
            presetList().push(fresh);
            settings().prompt_presets.active = fresh.id;
            saveSettings();
            toast('已新建「' + name + '」，现在可以改了', 'success');
            renderPromptDrawer(true);
        });

        $root.on('click', '#lcl2_preset_rename', function () {
            var cur = activePresetFor(story());
            if (!cur) return;
            var name = window.prompt('改成什么名字？', cur.name);
            if (name === null) return;
            cur.name = trim(name) || cur.name;
            saveSettings();
            renderPromptDrawer(true);
        });

        $root.on('click', '#lcl2_preset_del', function () {
            var cur = activePresetFor(story());
            if (!cur) return;
            if (!window.confirm('删除预设「' + cur.name + '」？固定用它的故事会自动回到内置。')) return;
            var list = presetList();
            for (var i = 0; i < list.length; i++) {
                if (list[i].id === cur.id) { list.splice(i, 1); break; }
            }
            settings().prompt_presets.active = 'builtin';
            var st = story();
            if (st && st.config.prompt_preset === cur.id) { st.config.prompt_preset = ''; saveStory(); }
            saveSettings();
            toast('已删除', 'info');
            renderPromptDrawer(true);
        });

        $root.on('change', '#lcl2_preset_pin', function () {
            var st = story();
            if (!st) return;
            if ($(this).prop('checked')) {
                var cur = activePresetFor(st);
                if (!cur) {
                    $(this).prop('checked', false);
                    return toast('内置是默认腔调，不需要固定——想固定先新建一个副本', 'info');
                }
                st.config.prompt_preset = cur.id;
                log('本故事已固定使用提示词预设「' + cur.name + '」。');
            } else {
                st.config.prompt_preset = '';
                log('本故事的提示词预设改回跟随全局。');
            }
            saveStory();
            renderPromptDrawer(true);
        });

        $root.on('change', '.lcl2-slot-text', function () {
            var cur = activePresetFor(story());
            if (!cur) return;   // 内置只读
            var slot = $(this).closest('.lcl2-slot').data('slot');
            var val = String($(this).val() || '');
            // 注入模板缺 {{线索}} 等于空注入，故事照跑但一条都送不出去——这种坑必须拦
            if (slot === 'inject' && val.indexOf('{{线索}}') < 0) {
                toast('注入模板必须包含 {{线索}}，否则线索送不出去。已还原这一格。', 'warning');
                $(this).val(cur.inject || BUILTIN_PROMPTS.inject);
                return;
            }
            cur[slot] = val;
            saveSettings();
            if (slot === 'compiler' && val.indexOf('{{力度}}') < 0) {
                toast('这一格删掉了 {{力度}}，「线索力度」下拉框对编译将不再起作用', 'info');
            }
            renderPromptDrawer(true);
        });

        $root.on('click', '.lcl2-slot-reset', function () {
            var cur = activePresetFor(story());
            if (!cur) return;
            var slot = $(this).closest('.lcl2-slot').data('slot');
            cur[slot] = BUILTIN_PROMPTS[slot];
            saveSettings();
            renderPromptDrawer(true);
        });

        // 打字期间被推迟的重建，失焦后补上
        $root.on('blur', '.lcl2-slot-text', function () {
            setTimeout(function () {
                if (promptSlotsDirty && !$('#lcl2_prompt_slots').find('textarea:focus').length) renderPromptDrawer(true);
            }, 0);
        });

        /* 调序：池子顺序即发牌顺序（顺序档），也是分层洗牌的切段依据。
         * 已送出的不参与调序——它已经在故事里了，挪位置没有意义还会让人误会。 */
        $root.on('click', '.lcl2-clue-move', function () {
            var st = story();
            if (!st) return;
            var id = $(this).closest('.lcl2-clue').data('id');
            var dir = parseInt($(this).data('dir'), 10) || 0;
            var from = -1, i;
            for (i = 0; i < st.clues.length; i++) if (st.clues[i].id === id) { from = i; break; }
            if (from < 0) return;
            if (st.clues[from].used) return toast('已送出的线索不能挪位置', 'info');
            var to = from + dir;
            if (to < 0 || to >= st.clues.length) return;
            if (st.clues[to].used) return toast('不能挪到已送出的线索之前', 'info');
            var tmp = st.clues[from]; st.clues[from] = st.clues[to]; st.clues[to] = tmp;
            // 顺序档的发牌序就是池子顺序，跟着一起换；随机/分层档的序是独立的，不动
            if ((st.config.order_mode || 'sequential') === 'sequential' && isArray(st.clock.order)) {
                st.clock.order = st.clues.map(function (c) { return c.id; });
            }
            saveStory();
            renderClueList(true);
        });

        $root.on('click', '.lcl2-clue-fire', function () {
            var id = $(this).closest('.lcl2-clue').data('id');
            manualDispatch(id);
        });
        $root.on('click', '.lcl2-clue-del', function () {
            var st = story();
            if (!st) return;
            var id = $(this).closest('.lcl2-clue').data('id');
            if (st.clock.active_id === id) return toast('这条正在台上，先熄灭或等它退场再删', 'warning');
            var at = -1, gone = null;
            for (var i = 0; i < st.clues.length; i++) {
                if (st.clues[i].id === id) { at = i; gone = st.clues[i]; st.clues.splice(i, 1); break; }
            }
            st.clock.cursor = usedCount(st);
            saveStory();
            renderPanel();
            if (!gone) return;
            offerUndo('已删除线索 #' + (at + 1), function () {
                var st2 = story();
                if (!st2) return;
                putBack(st2.clues, at, gone);
                st2.clock.cursor = usedCount(st2);
                saveStory();
                renderClueList(true);
                renderPanel();
            });
        });
    }


    /* ================================================================
     * 10. ✨ 星星点灯（第二幕 · 分镜成长）
     *
     *  用户是编剧，把角色的一生切成几段「幕」，交给小萤火按顺序挂上去。
     *  小萤火每隔几轮抬一次头，读最近剧情，判断该不该进下一幕。
     *
     *  与第一幕的根本差别 —— 第一幕是「发」，这一幕是「挂」：
     *    线索一条条累积，送出去的还留在故事里；
     *    幕本同一时刻只有一块挂着，换下来的必须真的消失，
     *    不消失就等于把整条时间线一次性全给了模型，梯度当场塌掉。
     *
     *  为什么这样有效：角色卡是一整块塞给模型的，没有时间轴——
     *  写着「18-27 开朗，30 后心狠手辣」，模型读到的是一个
     *  「开朗过、变过、现在心狠手辣」的人，全部特质同时在线，
     *  开局第一句就带着狠劲。挂幕本时模型上下文里根本没有后面那几段，
     *  它演不出来，不是被压着不演，是真的不知道。这比任何
     *  「请循序渐进」的指令都硬。
     *
     *  四条规矩：
     *   1. 同一时刻只有一幕挂着（换幕 = 覆盖注入，旧的自动没）
     *   2. 只准前进不准后退（AI 判断一定会错；后退只能由人手动）
     *   3. 换幕必须留痕（哪一轮、从哪一幕到哪一幕、为什么）
     *   4. 注入末尾强制附降温语（防止模型拿到走向就当场兑现）
     * ================================================================ */

    var ACT_MAX = 12;           // 一条时间线切到 12 段已经很细了
    var ACT_FIELD_MAX = 600;
    var ACT_DEFAULT_ROUNDS = 6;
    var ACT_PILOT_MIN = 2;      // 领航员模式：本幕至少演几轮才开始问（省钱，也防第一轮就翻）
    var ACT_PILOT_CAP = 10;     // 领航员模式下新账本的默认上限：它是兜底不是节拍，比轮钟的 6 松

    /* 降温语：写死，不进用户可编辑区。
     * 模型刚拿到一个明确的戏剧目标（比如「这一段玩追妻火葬场」）
     * 天然想立刻兑现——第一句就让男主跪下。踩过一次就知道多疼。 */
    var ACT_COOLDOWN = '这是本段的走向，不是本回合的任务。让它自然长出来，不要急于兑现。';

    function blankActBook() {
        return {
            v: 3,                 // v1 愿望星图（废弃）；v2 分镜成长（手写+领航员预留）；v3 轮钟+切星
            locked: false,
            outline: '',          // 玩家扔进来的大纲原文——只进编译请求，永不注入
            default_rounds: ACT_PILOT_CAP,        // 新账本默认领航员，这个数是上限；切回轮钟它就是节拍
            s_round: 0,
            current_idx: -1,      // 当前挂着第几幕（-1 = 还没开幕）
            act_entered_round: 0, // 当前幕是第几轮挂上的（算「本幕已演几轮」用）
            finished: false,      // 最后一幕演满 → 落幕态（幕本仍挂着，不撤）
            pilot: 'pilot',       // 推进方式：pilot 领航员（每轮判「到位」，轮数变上限）/ clock 轮钟（零 API）。新账本默认领航员
            pilot_min: ACT_PILOT_MIN, // 领航员：本幕至少演几轮再问
            pilot_verdict: null,  // 领航员最近一次裁决 {for_round, act_idx, done, reason}——下一条玩家消息时消费
            acts: [],
            brief: '',            // 随身须知正文（一次性注入用）
            brief_rounds: 1,      // 按一次管几轮
            brief_left: 0,        // 还剩几轮有效
            ledger: []            // 第二幕自己的流水，与第一幕分家
        };
    }

    /* v2 → v3 轻迁移：v3.0 用户可能已手写了幕本，不能零迁移。
     * 「进场条件」原是给领航员判的，现在没有领航员，语义并进上一幕的「到位」。 */
    function migrateActBookV2(ab) {
        var acts = isArray(ab.acts) ? ab.acts : [];
        for (var i = 0; i < acts.length; i++) {
            var a = acts[i];
            if (i > 0 && trim(a.enter) && !trim(acts[i - 1].done)) acts[i - 1].done = trim(a.enter);
            delete a.enter;
            if (typeof a.done !== 'string') a.done = '';
            if (typeof a.forbid !== 'string') a.forbid = '';
            if (typeof a.rounds !== 'number') a.rounds = 0;
            if (!a.source) a.source = 'hand';
        }
        var fresh = blankActBook();
        fresh.locked = !!ab.locked;
        fresh.pilot = 'clock';   // 从 v2 升上来的是老用户，行为不变
        fresh.default_rounds = clamp(parseInt(ab.interval, 10) || ACT_DEFAULT_ROUNDS, 1, 999);
        fresh.s_round = parseInt(ab.s_round, 10) || 0;
        fresh.current_idx = typeof ab.current_idx === 'number' ? ab.current_idx : -1;
        fresh.act_entered_round = fresh.s_round;
        fresh.acts = acts;
        fresh.brief = typeof ab.brief === 'string' ? ab.brief : '';
        fresh.brief_rounds = parseInt(ab.brief_rounds, 10) || 1;
        fresh.brief_left = parseInt(ab.brief_left, 10) || 0;
        fresh.ledger = isArray(ab.ledger) ? ab.ledger : [];
        pushLog(fresh.ledger, '幕本已升级到 v3：「进场条件」并入上一幕的「到位」，每幕新增「不准」与「本幕轮数」——请给每幕补上「不准」。');
        return fresh;
    }

    function actBook() {
        var st = story();
        if (!st) return null;
        if (isObject(st.act_book) && st.act_book.v === 2) {
            st.act_book = migrateActBookV2(st.act_book);
            saveStory();
        } else if (!isObject(st.act_book) || st.act_book.v !== 3) {
            // v1 愿望星图不做迁移：数据形状与心智模型都不同。旧数据原样留在账本里不动。
            st.act_book = blankActBook();
            seedDefaults('act', st.act_book);
        }
        var ab = st.act_book;
        if (!isArray(ab.acts)) ab.acts = [];
        if (!isArray(ab.ledger)) ab.ledger = [];
        if (typeof ab.brief !== 'string') ab.brief = '';
        if (typeof ab.outline !== 'string') ab.outline = '';
        if (typeof ab.default_rounds !== 'number') ab.default_rounds = ACT_DEFAULT_ROUNDS;
        if (typeof ab.act_entered_round !== 'number') ab.act_entered_round = 0;
        if (ab.pilot !== 'pilot' && ab.pilot !== 'clock') ab.pilot = 'clock';   // 老账本没有这个字段 → 轮钟，行为与旧版一致；新账本在 blankActBook 里已是领航员
        if (typeof ab.pilot_min !== 'number') ab.pilot_min = ACT_PILOT_MIN;
        if (!isObject(ab.pilot_verdict)) ab.pilot_verdict = null;
        return ab;
    }

    function currentAct(ab) {
        if (!ab || ab.current_idx < 0 || ab.current_idx >= ab.acts.length) return null;
        return ab.acts[ab.current_idx];
    }

    function actNeedRounds(ab, act) {
        var own = act && parseInt(act.rounds, 10);
        if (own > 0) return clamp(own, 1, 999);
        return clamp(parseInt(ab.default_rounds, 10) || ACT_DEFAULT_ROUNDS, 1, 999);
    }

    function actPlayed(ab) {
        return Math.max(0, (parseInt(ab.s_round, 10) || 0) - (parseInt(ab.act_entered_round, 10) || 0));
    }

    function actLog(msg) {
        var ab = actBook();
        if (!ab) return;
        pushLog(ab.ledger, msg);
        saveStory();
        renderLogSoon();
        noteAlert('act', msg);
    }

    /* ---- 三条注入通道各管各的 ----
     * 线索（第一幕，一次性）／幕本（第二幕，常驻）／须知（一次性，手动）
     * 绝不能合并：正挂着「巨变」时按一下须知，如果共用通道就会把布景冲掉。 */

    function actInject(text) {
        var c = ctx();
        var depth = clamp(parseInt(settings().depth, 10) || 1, 0, 20);
        if (!isOn()) text = '';   // 总电闸（底层）
        try { c.setExtensionPrompt(INJECT_KEY_ACT, text, 1, depth + 1, false, 0); }
        catch (e) {
            try { c.setExtensionPrompt(INJECT_KEY_ACT, text, 1, depth + 1); }
            catch (e2) { log('✗ 幕本注入口调用失败：' + (e2 && e2.message || e2)); }
        }
        noteOnAir(INJECT_KEY_ACT, text, depth + 1);
    }
    function actClearInjection() { actInject(''); }

    function briefInject(text) {
        var c = ctx();
        var depth = clamp(parseInt(settings().depth, 10) || 1, 0, 20);
        if (!isOn()) text = '';   // 总电闸（底层）
        try { c.setExtensionPrompt(INJECT_KEY_BRIEF, text, 1, depth, false, 0); }
        catch (e) {
            try { c.setExtensionPrompt(INJECT_KEY_BRIEF, text, 1, depth); }
            catch (e2) { log('✗ 须知注入口调用失败：' + (e2 && e2.message || e2)); }
        }
        noteOnAir(INJECT_KEY_BRIEF, text, depth);
    }
    function briefClearInjection() { briefInject(''); }

    /* 幕本注入正文。常驻——挂上去就一直在，直到被下一幕覆盖或手动撤下。
     * 演员只看当前这颗星：不给上一幕、不给下一幕、也不给「到位」——
     * 到位是给人看进度的，给演员看等于告诉它该翻页了。 */
    /* 两幕各写各的账本，谁也不知道谁在藏什么。
     * 这道闸让它们对上话：「不准」里若出现了第一幕秘密的原文片段，
     * 说明这一栏正在把秘密写给演员看——拦下，让用户改成行为句。 */
    /* 正文类的字（演什么、幕名、环境卡四栏）用宽一点的窗：
     * 它们是成段的叙述，免不了提到「将军府的大小姐」这种公开设定里的词，
     * 六字窗会把这些也当成泄密。八字连续重合才拦——
     * 八个字原样对上，基本只能是把秘密那句话抄过来了。 */
    var PROSE_LEAK_WINDOW = 8;

    function forbidLeakCheck(text, win) {
        var st = story();
        return guardedFragment(text, st && st.hidden_secret, win > 0 ? win : 6, st && st.protected_words);
    }

    /* 一幕里凡是原样给演员看的字：不准、演什么、幕名。撞上第一幕的秘密就返回那一截，没撞返回 null。
     * v3.12 之前只查「不准」——「演什么」同样原样进演员上下文，却一直没人看着。 */
    function actLeak(act) {
        if (!act) return null;
        return forbidLeakCheck(act.forbid) || forbidLeakCheck(act.play, PROSE_LEAK_WINDOW) || forbidLeakCheck(act.name, PROSE_LEAK_WINDOW);
    }

    /* 环境卡公开的四栏。出口条件不进演员上下文，不查。 */
    function sceneLeak(sc) {
        if (!sc) return null;
        return forbidLeakCheck(sc.name, PROSE_LEAK_WINDOW) || forbidLeakCheck(sc.env, PROSE_LEAK_WINDOW)
            || forbidLeakCheck(sc.cast, PROSE_LEAK_WINDOW) || forbidLeakCheck(sc.rules, PROSE_LEAK_WINDOW);
    }

    function actInjectText(act) {
        if (!act) return actClearInjection();
        /* 总闸：录入时查过一遍，这里再查一遍——秘密是可以后改的，
         * 昨天干净的幕本，今天改了秘密就可能撞上。撞了宁可空着，不挂。 */
        var leak = actLeak(act);
        if (leak) {
            actLog('✗ 这一幕的文字和第一幕的秘密重合（' + leak + '），已拦下，没有挂给演员。改掉重合的字它会自己重新挂上。');
            return actClearInjection();
        }
        var parts = ['【本段设定 · 常驻】'];
        if (trim(act.name)) parts.push('当前阶段：' + trim(act.name));
        if (trim(act.play)) parts.push(trim(act.play));
        if (trim(act.forbid)) {
            parts.push('');
            // 措辞用「边界」不用「不会发生」——后者是在陈述世界，前者是在划线。
            // 模型对否定句本来就弱，说「不准 X」反而让 X 更显眼，所以只放行为边界。
            parts.push('本段的边界（演到这里为止，不要越过）：');
            parts.push(trim(act.forbid));
        }
        parts.push('');
        parts.push(ACT_COOLDOWN);
        var text = parts.join('\n');
        if (hasResidualMacro(text)) {
            actLog('⚠ 幕本里有残留宏，已拦下改为空注入。请检查这一幕的文字。');
            return actClearInjection();
        }
        actInject(text);
    }

    /* 换幕。只准前进；后退必须显式 force（只有手动撤回会传） */
    function gotoAct(idx, why, force) {
        var ab = actBook();
        if (!ab) return false;
        if (idx < -1 || idx >= ab.acts.length) return false;
        if (!force && idx <= ab.current_idx) return false;   // 规矩 2
        var from = currentAct(ab);
        ab.current_idx = idx;
        ab.act_entered_round = ab.s_round;   // 本幕已演从 0 起算（手动推进/撤回同样重置）
        ab.pilot_verdict = null;             // 裁决是针对某一幕的，换幕即作废
        if (force) ab.finished = false;
        var to = currentAct(ab);
        actInjectText(to);
        // 规矩 3：换幕必须留痕
        actLog('第 ' + ab.s_round + ' 轮：'
            + (from ? ('撤下「' + from.name + '」，') : '')
            + (to ? ('挂上「' + to.name + '」') : '幕本已全部撤下')
            + (why ? ('——' + why) : '') + '。');
        saveStory();
        return true;
    }

    /* ---- 随身须知：一次性，手动，第三条通道 ---- */

    function briefText(body) {
        return ['【本回合内部须知 · 不得出现在正文】', body, '',
            '用途：仅用于把角色演准。禁止任何一方说破，禁止解释来由。',
            '本回合只需自然流露，不要制造揭示时刻。'].join('\n');
    }

    function fireBrief() {
        if (powerGate()) return;
        var ab = actBook();
        if (!ab) return toast('请先打开一个聊天', 'warning');
        var body = trim(ab.brief);
        if (!body) return toast('随身须知还是空的——先把内容写好', 'warning');
        var n = clamp(parseInt(ab.brief_rounds, 10) || 1, 1, 10);
        var text = briefText(body);
        if (hasResidualMacro(text)) return toast('须知里有残留宏，已拦下', 'warning');
        briefInject(text);
        ab.brief_left = n;
        saveStory();
        actLog('随身须知已就位，管 ' + n + ' 轮。');
        toast('须知已就位（管 ' + n + ' 轮）', 'success');
        renderActPanel();
    }

    function clearBrief(silent) {
        var ab = actBook();
        if (!ab) return;
        ab.brief_left = 0;
        briefClearInjection();
        saveStory();
        if (!silent) { actLog('随身须知已撤下。'); renderActPanel(); }
    }

    /* ---- 生命周期：轮钟翻页 ---- */

    function actOnUserMessage() {
        var ab = actBook();
        if (!ab || !ab.locked) return;

        if (ab.pilot === 'pilot') checkPilotSource(ab);
        ab.s_round += 1;

        // 须知按轮递减。注意是在轮钟前进之后算——
        // 「管 1 轮」= 按下之后的那一次回复，用完即撤。
        if (ab.brief_left > 0) {
            ab.brief_left -= 1;
            if (ab.brief_left <= 0) {
                briefClearInjection();
                actLog('随身须知已用完，自动撤下。');
            }
        }

        // 还没开幕 → 第一条消息就把第一幕挂上
        if (ab.current_idx < 0 && ab.acts.length) {
            gotoAct(0, '故事开场');
            renderActPanel();
            return;
        }

        // 翻页判据两条，任一成立即翻：
        //  ① 领航员上一轮判了「到位」（只在领航员模式下算数；裁决必须是针对这一幕、这一轮的）
        //  ② 轮钟演满——轮钟模式下这是唯一判据；领航员模式下它是上限，防领航员一直判不到把戏拖死
        var cur = currentAct(ab);
        if (cur) {
            var need = actNeedRounds(ab, cur);
            var v = ab.pilot_verdict;
            var byPilot = ab.pilot === 'pilot' && v && v.done
                && v.for_round === ab.s_round - 1 && v.act_idx === ab.current_idx;
            var why = byPilot
                ? ('领航员判到位' + (v.reason ? ('：' + v.reason) : '') + '，翻页')
                : (ab.pilot === 'pilot' ? ('演到上限 ' + need + ' 轮，按轮钟翻页') : ('演满 ' + need + ' 轮，自动翻页'));
            if (byPilot || actPlayed(ab) >= need) {
                if (ab.current_idx + 1 < ab.acts.length) {
                    gotoAct(ab.current_idx + 1, why);
                } else if (!ab.finished) {
                    ab.finished = true;
                    ab.pilot_verdict = null;
                    actLog('第 ' + ab.s_round + ' 轮：最后一幕' + (byPilot ? '到位' : '演满') + '，落幕。幕本仍挂着——撤了演员会掉回角色卡的全量态。');
                    toast('🌠 走完了最后一幕', 'info');
                }
            }
        }
        saveStory();
        renderActPanel();
    }

    /* 幕本常驻，回复落地本身无需簿记。领航员模式下这里是它抬头看一眼的时机：
     * 与第一幕的智能调度同一条「一轮流水线」——在玩家阅读打字的空档里后台判，
     * 翻页仍在下一条玩家消息时同步发生，时序物理安全。 */
    function actOnAiMessage() {
        var ab = actBook();
        if (!ab || !ab.locked || ab.finished || ab.pilot !== 'pilot') return;
        askPilot(false);
    }

    /* ---- 领航员：这一幕「到位」了没 ---- */

    var pilotFlight = null;   // 防重复起飞

    function pilotUserPrompt(act, recentText) {
        var parts = [];
        parts.push('【这一幕 · 演什么】\n' + trim(act.play));
        parts.push('【这一幕 · 到位（判据）】\n' + trim(act.done));
        parts.push('【最近正文】\n' + (recentText || '（还没有正文）'));
        parts.push('按上面的判据，这一幕到位了吗？');
        return parts.join('\n\n');
    }

    /* 解析：第一行认 DONE / NOT_YET（也认中文「到位」「没到」），第二行是理由。
     * 第一行认不出时整段里搜 DONE 兜底；仍认不出 → unknown，按没到处理，原话进日志。 */
    function parsePilotVerdict(raw) {
        var t = trim(trim(raw).replace(/^```\w*\s*/, '').replace(/\s*```$/, ''));
        var lines = t.split(/\r?\n/);
        var first = trim(lines[0]).toUpperCase().replace(/^[\s\-*#>：:「」"']+/, '');
        var reason = trim(lines.slice(1).join(' ')).replace(/^[理由说明：:\s]+/, '').slice(0, 60);
        if (/^DONE\b/.test(first) || /^到位/.test(first)) return { done: true, reason: reason };
        if (/^NOT[_ ]?YET\b/.test(first) || /^(没|未|还没|尚未)到/.test(first)) return { done: false, reason: reason };
        if (/\bDONE\b/.test(t) && !/NOT[_ ]?YET/.test(t)) return { done: true, reason: peek(t, 60) };
        if (/NOT[_ ]?YET/.test(t)) return { done: false, reason: peek(t, 60) };
        return { done: false, reason: '', unknown: true };
    }

    // 裁决只认当时那条可见回复和当前幕。发出下一条玩家消息时，向前跳过它。
    // 存一个短标记，不另存聊天正文。绘图等隐藏段的变化不影响判定。
    function pilotSource(ab) {
        var chat = ctx().chat || [], cur = currentAct(ab);
        if (!cur) return '';
        var basis = simpleHash(JSON.stringify([cur.id, cur.name, cur.play, cur.done]));
        for (var i = chat.length - 1; i >= 0; i--) {
            var m = chat[i];
            if (!m || m.is_user || m.is_system) continue;
            return [basis, i, m.swipe_id || 0, simpleHash(cleanMessageText(m.mes))].join('/');
        }
        return basis + '/empty';
    }

    function checkPilotSource(ab) {
        var v = ab && ab.pilot_verdict;
        if (!v || v.stale || v.failed || v.act_idx !== ab.current_idx || v.for_round !== ab.s_round) return false;
        if (v.source === pilotSource(ab)) return false;
        ab.pilot_verdict = { for_round: ab.s_round, act_idx: ab.current_idx, stale: true, done: false, reason: '' };
        actLog('第 ' + ab.s_round + ' 轮：回复或幕本已变，原裁决作废。需要重判可点「问领航员」。');
        saveStory();
        return true;
    }

    function onPilotEdit() {
        clearTurnPreview();
        var meta = ctx().chatMetadata, st = meta && meta[EXT_NAME], ab = st && st.act_book;
        if (ab && ab.locked && ab.pilot_verdict && isOn() && checkPilotSource(ab)) renderActPanel();
    }

    function pilotMin(ab) {
        return clamp(parseInt(ab.pilot_min, 10) || 0, 0, 99);
    }

    /* manual=true 是面板上「问领航员」按钮：跳过最少轮数与「本轮已问过」两道门，
     * 且在轮钟模式下也能问——只是问出来的结果不翻页，日志会说清楚。 */
    function askPilot(manual) {
        var ab = actBook();
        if (!ab || !ab.locked) { if (manual) toast('先开演，领航员才有戏可看', 'warning'); return; }
        var cur = currentAct(ab);
        if (!cur) { if (manual) toast('第一幕还没挂上——你先行动一次', 'info'); return; }
        if (ab.finished) { if (manual) toast('已经落幕了', 'info'); return; }
        if (!trim(cur.done)) {
            // 没写「到位」就没判据。自动模式只提醒一次（记一条假裁决占位，本幕不再重复提醒）
            if (manual) toast('这一幕没写「到位」，领航员没有判据。先给它一句「演到什么算完」。', 'warning');
            else if (!(ab.pilot_verdict && ab.pilot_verdict.act_idx === ab.current_idx && ab.pilot_verdict.nodone)) {
                ab.pilot_verdict = { for_round: -1, act_idx: ab.current_idx, done: false, reason: '', nodone: true };
                actLog('⚠ 「' + cur.name + '」没写「到位」，领航员没有判据，这一幕只能靠轮钟上限或手动推进。');
                saveStory();
            }
            return;
        }
        if (!manual && actPlayed(ab) < pilotMin(ab)) return;
        var v = ab.pilot_verdict;
        // 重抽不重问：同一轮、同一幕已经问过（含失败）就不再打接口
        if (!manual && v && v.for_round === ab.s_round && v.act_idx === ab.current_idx) {
            if (checkPilotSource(ab)) renderActPanel();
            return;
        }
        if (pilotFlight) { if (manual) toast('领航员正在看，稍等', 'info'); return; }

        var homeToken = chatToken();
        var round = ab.s_round, idx = ab.current_idx, actName = cur.name, source = pilotSource(ab);
        var recent = recentStoryText(8, READ_FUSE.story);
        var st = story();
        if (manual) toast('🔭 领航员在看……', 'info');
        pilotFlight = callSmallApi('api3', '领航员', buildPrompt('pilot', st), pilotUserPrompt(cur, recent.text))
            .then(function (raw) {
                if (chatChangedSince(homeToken)) return;   // 人已经走了：作废，绝不写进别的聊天
                var fresh = actBook();
                if (!fresh || !fresh.locked || fresh.finished || fresh.current_idx !== idx || fresh.s_round !== round) return;
                var verdict = parsePilotVerdict(raw);
                fresh.pilot_verdict = { for_round: round, act_idx: idx, source: source, done: verdict.done, reason: verdict.reason };
                if (checkPilotSource(fresh)) return;
                if (verdict.unknown) {
                    actLog('第 ' + round + ' 轮：领航员没给出明确裁决，按没到处理。它说的是：' + peek(raw));
                } else if (verdict.done) {
                    if (fresh.pilot === 'pilot') {
                        actLog('第 ' + round + ' 轮：领航员判「' + actName + '」到位' + (verdict.reason ? ('——' + verdict.reason) : '') + '。你的下一次行动就翻下一幕；觉得翻早了，翻过去之后点「撤回上一幕」。');
                        toast('🔭 领航员：这一幕到位了，你下一次行动翻页', 'info');
                    } else {
                        actLog('第 ' + round + ' 轮：领航员判「' + actName + '」到位' + (verdict.reason ? ('——' + verdict.reason) : '') + '。当前推进方式是轮钟，它说了不算；想翻就点「推进下一幕」，想让它以后自动翻就把推进方式切到领航员。');
                    }
                } else if (manual) {
                    actLog('第 ' + round + ' 轮：领航员判「' + actName + '」还没到' + (verdict.reason ? ('——' + verdict.reason) : '') + '。');
                }
                saveStory();
            })
            .catch(function (err) {
                if (chatChangedSince(homeToken)) return;
                var fresh = actBook();
                var msg = String(err && err.message || err);
                // 记为「本轮已试过」，玩家每重抽一次不会再打一次接口
                if (!fresh || !fresh.locked || fresh.finished || fresh.current_idx !== idx || fresh.s_round !== round) return;
                fresh.pilot_verdict = { for_round: round, act_idx: idx, done: false, reason: '', failed: true };
                saveStory();
                if (/未配置/.test(msg)) {
                    // 连接都没有：这一局只提醒一次，别每轮刷一条同样的错
                    if (fresh && !fresh.pilot_noapi_warned) {
                        fresh.pilot_noapi_warned = true;
                        saveStory();
                        actLog('⚠ 领航员没有连接可用（' + msg + '）。这一局按轮数上限翻页。去本页 ⑥ 连接里填一个，或把「怎么翻页」切回轮钟。');
                        if (manual) toast('领航员没有连接可用，去本页 ⑥ 连接里填', 'warning');
                    }
                    return;
                }
                actLog('领航员出错（' + msg + '），本轮按没到处理；轮数上限照旧兜底。');
            })
            .then(function () { pilotFlight = null; renderActPanel(); });
        renderActPanel();   // 让面板立刻显示「正在看」
    }

    /* 切聊天后注入位会被清空，当前幕必须重新挂回去——
     * 这正是「常驻」与第一幕「一次性」最容易出岔子的地方。 */
    function actOnChatChanged() {
        actClearInjection();
        briefClearInjection();
        if (!isOn()) return;   // 总电闸：只清不挂幕本
        var ab = actBook();
        if (!ab || !ab.locked) return;
        checkPilotSource(ab);
        var cur = currentAct(ab);
        if (cur) actInjectText(cur);
        if (ab.brief_left > 0 && trim(ab.brief)) briefInject(briefText(trim(ab.brief)));
    }

    /* ---- 幕本增删改 ---- */

    function blankAct(name, play, done, forbid, source) {
        return {
            id: uid('act'),
            name: trim(name).slice(0, 60),
            play: trim(play).slice(0, ACT_FIELD_MAX),
            done: trim(done).slice(0, 200),
            forbid: trim(forbid).slice(0, 300),
            rounds: 0,
            source: source || 'hand'
        };
    }

    function addAct(name, play, done, forbid) {
        var ab = actBook();
        if (!ab) return toast('请先打开一个聊天', 'warning');
        if (ab.locked) return toast('已开演，先收起才能改幕本', 'warning');
        name = trim(name).slice(0, 60);
        if (!name) return toast('给这一幕起个名字，比如「18-27 少年」', 'warning');
        if (ab.acts.length >= ACT_MAX) return toast('最多 ' + ACT_MAX + ' 幕，够细了', 'warning');
        var fresh = blankAct(name, play, done, forbid, 'hand');
        var leak = actLeak(fresh);
        if (leak) return toast('这一幕里有和第一幕秘密重合的字（' + leak + '），演员会原样看到。换个说法再加。', 'warning');
        ab.acts.push(fresh);
        saveStory();
        actLog('新增一幕：' + name + '（共 ' + ab.acts.length + ' 幕）。');
        renderActPanel(true);
    }

    function removeAct(id) {
        var ab = actBook();
        if (!ab || ab.locked) return toast('已开演，先收起才能改幕本', 'warning');
        for (var i = 0; i < ab.acts.length; i++) {
            if (ab.acts[i].id === id) {
                var nm = ab.acts[i].name;
                ab.acts.splice(i, 1);
                if (ab.current_idx >= ab.acts.length) ab.current_idx = ab.acts.length - 1;
                saveStory();
                actLog('删除了一幕：' + nm + '。');
                renderActPanel(true);
                return;
            }
        }
    }

    function moveAct(id, dir) {
        var ab = actBook();
        if (!ab || ab.locked) return toast('已开演，先收起才能调整顺序', 'warning');
        var from = -1, i;
        for (i = 0; i < ab.acts.length; i++) if (ab.acts[i].id === id) { from = i; break; }
        if (from < 0) return;
        var to = from + dir;
        if (to < 0 || to >= ab.acts.length) return;
        var t = ab.acts[from]; ab.acts[from] = ab.acts[to]; ab.acts[to] = t;
        saveStory();
        renderActPanel(true);
    }

    function lockActBook(lock) {
        // 收起（lock=false）在闸关着时照样允许——那是往回退，不产生注入
        if (lock && powerGate()) return;
        var ab = actBook();
        if (!ab) return toast('请先打开一个聊天', 'warning');
        if (lock && !ab.acts.length) return toast('至少有一幕才能开演', 'warning');
        ab.locked = !!lock;
        ab.s_round = 0;
        ab.act_entered_round = 0;
        ab.current_idx = -1;
        ab.finished = false;
        ab.pilot_verdict = null;
        actClearInjection();
        if (lock) {
            actLog('分镜已开演，共 ' + ab.acts.length + ' 幕，' + (ab.pilot === 'pilot'
                ? ('由领航员判「到位」翻页，每幕最多 ' + ab.default_rounds + ' 轮、至少演 ' + pilotMin(ab) + ' 轮才开始问')
                : ('默认每幕 ' + ab.default_rounds + ' 轮')) + '。你的下一次行动，第一幕就挂上。');
            toast('分镜已开演', 'success');
        } else {
            actLog('分镜已收起，幕本可以继续改。');
        }
        saveStory();
        renderActPanel(true);
    }

    function actNext() {
        if (powerGate()) return;
        var ab = actBook();
        if (!ab || !ab.locked) return toast('先开演才能推进', 'warning');
        if (ab.current_idx + 1 >= ab.acts.length) return toast('已经是最后一幕了', 'info');
        gotoAct(ab.current_idx + 1, '你手动推进');
        renderActPanel(true);
    }

    /* 撤回上一幕：轮钟一定会有翻早的时候，关键是错了能一秒钮回来。
     * 这是唯一允许后退的入口，且必须由人点。 */
    function actBack() {
        if (powerGate()) return;
        var ab = actBook();
        if (!ab || !ab.locked) return;
        if (ab.current_idx <= 0) return toast('已经是第一幕了', 'info');
        gotoAct(ab.current_idx - 1, '你手动撤回', true);
        renderActPanel(true);
    }

    /* ---- 切星：大纲 → 幕（编译连接）---- */

    var splitState = { running: false };

    function parseActsJson(rawText) {
        var raw = trim(rawText).replace(/^```(?:json)?/i, '').replace(/```$/, '');
        assertNotUpstreamRefusal(raw);
        var jsonText = recoverJsonObject(raw) || raw;
        var data;
        try { data = JSON.parse(jsonText); }
        catch (e) { throw new Error('模型输出无法解析为 JSON（前 80 字）：' + raw.slice(0, 80)); }
        var list = data && data.acts;
        if (!isArray(list)) throw new Error('模型输出里没有 acts 数组（前 80 字）：' + raw.slice(0, 80));
        var out = [];
        var leaked = 0, leakedPlay = 0;
        for (var i = 0; i < list.length; i++) {
            var a = list[i] || {};
            var play = trim(a.play);
            if (!play) continue;
            var name = trim(a.name) || ('第 ' + (out.length + 1) + ' 幕');
            var act = blankAct(name, play, a.done, isArray(a.forbid) ? a.forbid.join('；') : a.forbid, 'compiled');
            if (hasResidualMacro(act.play + act.forbid + act.name)) continue;
            // 切星的模型未必听话：「不准」里若写进了第一幕的秘密，原样注给演员就是当场泄底。
            // 这里只摘掉那一栏，不废整幕——幕本还有用，用户补一条行为边界即可。
            var leak = forbidLeakCheck(act.forbid);
            if (leak) {
                act.forbid = '';
                leaked++;
            }
            // 「演什么」和幕名同样原样给演员看：撞了就清那一栏，幕留着让玩家自己补
            if (forbidLeakCheck(act.play, PROSE_LEAK_WINDOW)) { act.play = ''; leakedPlay++; }
            if (forbidLeakCheck(act.name, PROSE_LEAK_WINDOW)) { act.name = '第 ' + (out.length + 1) + ' 幕'; leakedPlay++; }
            out.push(act);
            if (out.length >= ACT_MAX) break;
        }
        if (out.length < 2) throw new Error('切出来的幕少于 2 幕，整批作废。');
        if (leakedPlay) actLog('⚠ 有 ' + leakedPlay + ' 处「演什么」或幕名写进了第一幕的秘密，已清空——那一格是原样给演员看的，请自己重写，别把秘密那句话带进去。');
        if (leaked) actLog('⚠ 有 ' + leaked + ' 幕的「不准」写进了第一幕的秘密，已清空那一栏——请自己补一条只写行为的边界（例：这一段两人不能把话说破）。');
        return out;
    }

    function splitterUserPrompt(ab, materials, wantCount, reconnectFrom) {
        var parts = [];
        if (reconnectFrom) {
            parts.push('故事已经演到下面这里，和原计划有了偏差。不要把它拽回原路。保留原大纲里还没演的目标，从当前现场重新切剩下的幕，让它自然接上。已经演过的幕不要重写。');
            var done = [];
            for (var i = 0; i <= ab.current_idx && i < ab.acts.length; i++) done.push((i + 1) + '. ' + ab.acts[i].name + '：' + ab.acts[i].play);
            if (done.length) parts.push('【已经演过的幕（不要重写，只作为来路）】\n' + done.join('\n'));
            var rest = [];
            for (var j = ab.current_idx + 1; j < ab.acts.length; j++) rest.push((j - ab.current_idx) + '. ' + ab.acts[j].name + '：' + ab.acts[j].play);
            if (rest.length) parts.push('【原计划剩下的幕（目标保留，切法可以全改）】\n' + rest.join('\n'));
        }
        parts.push('【玩家写的脉络】\n' + ab.outline);
        if (materials.card) parts.push('【角色与开场设定】\n' + materials.card);
        if (materials.story) parts.push('【最近正文】\n' + materials.story
            + '\n\n这段正文只用于了解已发生的事实和故事现在走到哪——不要据此锁定场景。');
        parts.push(wantCount > 0
            ? ('请切成 ' + wantCount + ' 幕。输出 {"acts":[...]}。')
            : '幕数由你定（3～12）。输出 {"acts":[...]}。');
        return parts.join('\n\n');
    }

    function splitOutline(opts) {
        var reconnect = !!(opts && opts.reconnect);
        var ab = actBook();
        var st = story();
        if (!ab || !st) return Promise.reject(new Error('请先打开一个聊天。'));
        if (splitState.running) return Promise.reject(new Error('正在切星，稍等。'));
        if (!trim(ab.outline)) return Promise.reject(new Error('大纲还是空的——先把你想玩的脉络扔进来。'));
        if (!reconnect && ab.locked) return Promise.reject(new Error('已开演。想重切请先收起分镜；想在现场接上请用「从这里接上」。'));
        if (reconnect && (!ab.locked || ab.current_idx < 0)) return Promise.reject(new Error('「从这里接上」要在开演并挂上第一幕之后用。'));
        var wantCount = clamp(parseInt($('#lcl2_act_want').val(), 10) || 0, 0, ACT_MAX);

        splitState.running = true;
        setSplitUi(true, reconnect ? '正在从现场重切后面的幕……' : '正在读大纲、切星……');
        var homeToken = chatToken();
        function assertHome() {
            if (chatChangedSince(homeToken)) throw new Error('切星期间切换了聊天，本次作废。');
        }
        var materials = { card: '', story: '' };
        return Promise.resolve().then(function () {
            assertHome();
            materials.card = characterCardText(READ_FUSE.card);
            materials.story = recentStoryText(40, READ_FUSE.story).text;
            return callCompilerApi(
                buildPrompt('splitter', st),
                splitterUserPrompt(ab, materials, wantCount, reconnect),
                function (chars) { setSplitUi(true, '模型书写中，已接收 ' + chars + ' 字……'); },
                'act_api'
            );
        }).then(function (raw) {
            assertHome();
            var acts = parseActsJson(raw);
            if (reconnect) {
                var keep = ab.acts.slice(0, ab.current_idx + 1);
                var room = ACT_MAX - keep.length;
                ab.acts = keep.concat(acts.slice(0, Math.max(0, room)));
                ab.finished = false;
                actLog('第 ' + ab.s_round + ' 轮：从这里接上，重切了后 ' + (ab.acts.length - keep.length) + ' 幕，当前幕不动。');
                toast('已从现场接上，后 ' + (ab.acts.length - keep.length) + ' 幕重切', 'success');
            } else {
                ab.acts = acts;
                ab.current_idx = -1;
                ab.finished = false;
                actLog('切星完成：大纲切成 ' + acts.length + ' 幕，每幕都带「不准」。过一眼再开演。');
                toast('切成 ' + acts.length + ' 幕', 'success');
            }
            saveStory();
            splitState.running = false;
            setSplitUi(false, '');
            renderActPanel(true);
        }).catch(function (err) {
            splitState.running = false;
            setSplitUi(false, '');
            var msg = (err && err.message) || String(err);
            if (!chatChangedSince(homeToken)) actLog('✗ 切星失败：' + msg);
            toast('切星失败：' + msg, 'error');
            renderActPanel(true);
            throw err;
        });
    }

    function setSplitUi(running, text) {
        $('#lcl2_act_split, #lcl2_act_reconnect').prop('disabled', running);
        syncFloater();
        $('#lcl2_act_split_state').text(text || '');
    }

    /* ---- 面板 ---- */

    var actListDirty = false;

    function renderActPanel(force) {
        if (panelClosed()) { syncFloater(); return; }
        var $host = $('#lcl2_act_list');
        if (!$host.length) return;
        renderGuide(); syncFloater();
        try { renderStepPanel(force); } catch (e) { }   // 剧情步骤与分镜同页，同一批刷新时机
        var ab = actBook();
        if (!ab) { $host.html('<div class="lcl2-dim">（请先打开一个聊天）</div>'); $('#lcl2_act_map').html(''); sayStatus('act', '请先打开一个聊天', ''); return; }

        var cur = currentAct(ab);
        var byPilot = ab.pilot === 'pilot';
        var statusText;
        if (!ab.locked) statusText = '还没开演 · 已有 ' + ab.acts.length + ' 幕';
        else if (ab.finished) statusText = '🌠 走完了。' + ab.acts.length + ' 幕，' + ab.s_round + ' 轮。幕本仍挂着最后一幕。';
        else if (cur) statusText = '第 ' + (ab.current_idx + 1) + '/' + ab.acts.length + ' 幕「' + cur.name + '」 · 本幕已演 ' + actPlayed(ab) + '/' + actNeedRounds(ab, cur) + ' 轮' + (byPilot ? '（上限）' : '');
        else statusText = '已开演 · 你的下一次行动，第一幕就挂上';
        $('#lcl2_act_status').text(statusText);
        sayStatus('act', statusText, $('#lcl2_step_status').text());   // 第二行带上步骤进度：分格折起来也看得见走到第几步

        // 领航员一行：现在它怎么看
        $('input[name=lcl2_act_pilot][value=' + (byPilot ? 'pilot' : 'clock') + ']').prop('checked', true);
        $('#lcl2_act_rounds_label').text(byPilot ? '每幕最多几轮（兜底上限，每幕可单独覆盖）' : '每幕几轮（节拍，每幕可单独覆盖）');
        $('#lcl2_act_pilot_min_wrap').toggle(byPilot);
        fillIfIdle('#lcl2_act_pilot_min', pilotMin(ab));
        var pilotState = '';
        if (byPilot && ab.locked && cur && !ab.finished) {
            var v = ab.pilot_verdict;
            if (pilotFlight) pilotState = '🔭 领航员正在看这一轮……';
            else if (!trim(cur.done)) pilotState = '⚠ 这一幕没写「到位」，领航员没有判据，只能靠上限或手动推进。';
            else if (actPlayed(ab) < pilotMin(ab)) pilotState = '🔭 本幕至少演 ' + pilotMin(ab) + ' 轮，领航员还没开始问。';
            else if (v && v.act_idx === ab.current_idx && v.for_round === ab.s_round && v.stale) pilotState = '🔭 回复或幕本已变，旧判断作废。需要重判可点「问领航员」。';
            else if (v && v.act_idx === ab.current_idx && v.for_round === ab.s_round && v.done) pilotState = '🔭 领航员：到位了' + (v.reason ? ('——' + v.reason) : '') + '。你下一次行动翻页。';
            else if (v && v.act_idx === ab.current_idx && v.for_round === ab.s_round && v.failed) pilotState = '🔭 这一轮领航员出错了，按没到处理。';
            else if (v && v.act_idx === ab.current_idx && v.for_round === ab.s_round) pilotState = '🔭 领航员：还没到' + (v.reason ? ('——' + v.reason) : '') + '。';
            else pilotState = '🔭 领航员等下一次回复落地再看。';
        }
        $('#lcl2_act_pilot_state').text(pilotState).toggle(!!pilotState);
        $('#lcl2_act_ask').prop('disabled', !ab.locked || !cur || !!ab.finished || !!pilotFlight);
        $('#lcl2_act_lock').text(ab.locked ? (ab.finished ? '✨ 重新开演' : '收起分镜') : '✨ 开演');
        $('#lcl2_act_next').prop('disabled', !ab.locked || ab.current_idx + 1 >= ab.acts.length);
        $('#lcl2_act_back').prop('disabled', !ab.locked || ab.current_idx <= 0);
        $('#lcl2_act_reconnect').prop('disabled', !ab.locked || ab.current_idx < 0 || splitState.running);
        $('#lcl2_act_split').prop('disabled', ab.locked || splitState.running);
        $('#lcl2_act_mist').prop('disabled', false);
        $('#lcl2_act_end').toggle(!!ab.finished);
        fillIfIdle('#lcl2_act_rounds', ab.default_rounds);
        fillIfIdle('#lcl2_act_outline', ab.outline);
        fillIfIdle('#lcl2_brief_text', ab.brief);
        fillIfIdle('#lcl2_brief_n', ab.brief_rounds);
        $('#lcl2_brief_state').text(ab.brief_left > 0
            ? ('须知生效中，还剩 ' + ab.brief_left + ' 轮')
            : '须知未挂载');
        $('#lcl2_brief_off').prop('disabled', ab.brief_left <= 0);

        renderActMap(ab);

        if (!force && $host.find('textarea:focus, input:focus').length) { actListDirty = true; return; }
        actListDirty = false;

        if (!ab.acts.length) {
            $host.html('<div class="lcl2-dim">（还没有幕。上面扔一段大纲点「切成星」，或者在下面自己一幕一幕写。同一时刻只有一幕会挂给模型，后面的它根本看不见。）</div>');
            return;
        }

        var html = '';
        for (var i = 0; i < ab.acts.length; i++) {
            var a = ab.acts[i];
            var isCur = (i === ab.current_idx);
            var isPast = (i < ab.current_idx);
            var badge = isCur ? '<span class="lcl2-badge lcl2-badge-active">挂着</span>'
                : isPast ? '<span class="lcl2-badge lcl2-badge-used">已过</span>'
                    : '<span class="lcl2-badge">待上</span>';
            var ro = ab.locked ? ' readonly' : '';
            html += '<div class="lcl2-act' + (isCur ? ' lcl2-act-on' : '') + '" data-id="' + esc(a.id) + '">'
                + '<div class="lcl2-clue-head">第 ' + (i + 1) + ' 幕 ' + badge
                + (a.source === 'compiled' ? '<span class="lcl2-dim" style="margin-left:6px">切星</span>' : '')
                + (ab.locked ? '' : '<span class="lcl2-act-move" data-dir="-1" title="上移">↑</span>'
                    + '<span class="lcl2-act-move" data-dir="1" title="下移">↓</span>'
                    + '<span class="lcl2-act-del" title="删除这一幕">✕</span>')
                + '</div>'
                + '<div class="lcl2-act-row">'
                + '<input type="text" class="lcl2-act-f text_pole" data-f="name" value="' + esc(a.name) + '" placeholder="幕名，例：27-30 巨变"' + ro + '>'
                + '<input class="lcl2-act-f text_pole lcl2-act-rounds" data-f="rounds" type="number" min="0" max="999" value="' + (a.rounds > 0 ? a.rounds : '') + '" placeholder="轮数(空=全局)" title="本幕轮数，空 = 跟全局默认">'
                + '</div>'
                + '<label class="lcl2-label">演什么 + 想要什么戏（演员只看得到这一格和「不准」）</label>'
                + '<textarea class="lcl2-act-f text_pole" data-f="play" rows="4" placeholder="例：硬壳还没长好——警觉，但还会露出旧的柔软，两种质地在打架。这一段开始铺追妻火葬场：他开始后悔，她不接。"' + ro + '>' + esc(a.play) + '</textarea>'
                + '<label class="lcl2-label">不准（这一段绝对不能发生的事，拦演员抢跑的闸）</label>'
                + '<textarea class="lcl2-act-f text_pole" data-f="forbid" rows="2" placeholder="例：不准男主发现孩子是他的；不准任何一方先低头"' + ro + '>' + esc(a.forbid) + '</textarea>'
                + '<label class="lcl2-label">到位（演到什么算完——给你看进度、给领航员当判据，不给演员）</label>'
                + '<textarea class="lcl2-act-f text_pole" data-f="done" rows="1" placeholder="例：她做了离开的决定">' + esc(a.done) + '</textarea>'
                + '</div>';
        }
        $host.html(html);
    }

    /* 🌠 星图：进度，不是剧本。每幕一行，轮次区间从流水里推。 */
    function renderActMap(ab) {
        var $map = $('#lcl2_act_map');
        if (!$map.length) return;
        if (!ab.acts.length) { $map.html('<div class="lcl2-dim">（还没有星）</div>'); return; }
        // 从 ledger 推每幕的进入轮：匹配「第 N 轮：…挂上「幕名」」
        var enterRound = {};
        for (var k = 0; k < ab.ledger.length; k++) {
            var line = String(ab.ledger[k] && ab.ledger[k].msg || ab.ledger[k] || '');
            var m = line.match(/第 (\d+) 轮：.*挂上「([^」]+)」/);
            if (m) enterRound[m[2]] = parseInt(m[1], 10);
        }
        var html = '<div class="lcl2-map">';
        for (var i = 0; i < ab.acts.length; i++) {
            var a = ab.acts[i];
            var mark = i < ab.current_idx ? '✓' : i === ab.current_idx ? '✦' : '·';
            var cls = i < ab.current_idx ? 'lcl2-map-past' : i === ab.current_idx ? 'lcl2-map-cur' : 'lcl2-map-todo';
            var from = enterRound[a.name];
            var to = null;
            if (from != null) {
                var next = ab.acts[i + 1];
                if (next && enterRound[next.name] != null) to = enterRound[next.name];
                else if (i === ab.current_idx) to = ab.s_round;
            }
            var span = from != null ? ('第 ' + from + (to != null && to !== from ? '～' + to : '') + ' 轮') : '';
            html += '<div class="lcl2-map-row ' + cls + '"><span class="lcl2-map-mark">' + mark + '</span>'
                + '<span class="lcl2-map-name">' + (i + 1) + ' · ' + esc(a.name) + '</span>'
                + '<span class="lcl2-map-span">' + esc(span) + '</span></div>';
        }
        html += '</div>';
        $map.html(html);
    }
    /* ================================================================
     * 8a-2. 第二幕 · 🎬 剧情步骤（导演椅）
     *
     * 幕本管的是「这一阶段往哪走」，一挂十几轮；它拦不住演员把一段戏
     * 一口气演完——「去登山」，一层就登完回家了。这里管的是「这一回合
     * 落到哪一件事上」：玩家说清楚想玩什么，模型被强制先分析、再想成
     * N 步（N 玩家定），之后每一轮只把一步贴到演员耳边（depth 0），
     * 后面的步骤不在它的上下文里，所以它想抢也抢不到。
     *
     * 四条规矩：
     *   1. 一步占一个「回复位」：贴上→随下一次回复演出（重抽也带着它）→你再发言时换下一步。
     *      与第一幕线索同一套消费时序，连发不吞步，重抽不跳步。
     *   2. 只有第五条注入通道（INJECT_KEY_STEP）碰这件事，绝不与幕本 / 线索 / 须知合并。
     *   3. 想的过程要看得见：切步走真流式，模型的【分析】段实时摊到面板上，
     *      步骤才落账。它想得歪，你当场就知道，不用等它写完。
     *   4. 走完自动撤下。步骤是一段戏的调度，不是常驻布景——演完了演员该回到幕本的状态。
     * ================================================================ */

    var STEP_MIN = 2;
    var STEP_MAX = 20;
    var STEP_DEFAULT_N = 6;
    var STEP_FIELD_MAX = 400;
    var STEP_ANALYSIS_MAX = 4000;   // 分析留档上限——它是给你看的，不进任何注入

    /* 贴耳语：写死，不进编辑区。
     * 与幕本降温语相反：幕本要「别急着兑现」，步骤要「这一回合就演到这儿」。
     * 关键是最后一句——后面的事它不知道，就没法替剧情收尾。 */
    var STEP_TRAILER = [
        '这是导演给这一回合的调度：本回合的正文必须走到上面这件事，让它在场景里实实在在地发生。',
        '上面只给了事件，没给反应。在场的人怎么反应、说什么、做什么，由你按各自的性格和此刻的处境来演，不要照着任何预期的走向演。',
        '只演到这一步为止。这一步之后发生什么你不知道：不要往后推，不要替这段戏收尾，不要跳过它去演别的。不要提及这段文字本身。'
    ].join('\n');

    function blankStepBook() {
        return {
            v: 1,
            wish: '',               // 玩家想玩什么——只进切步请求，永不注入
            want: STEP_DEFAULT_N,   // 强制想成几步
            per_step: 1,            // 每步演几轮（默认一轮一步）
            link: 'follow',         // 怎么接：follow 接着现场 / fresh 另起一段（上一段演完了，换地方或跳时间）
            analysis: '',           // 上一次切步时模型的【分析】段，留档给你看
            on: false,              // 正在推进
            cursor: -1,             // 当前贴着第几步（-1 = 还没开始）
            served: 0,              // 当前步已经服务过几个回复位
            used: false,            // 当前步被至少一次生成用过（回复落地置真；你再发言时结算）
            s_round: 0,             // 开始推进以来你发了几条消息
            finished: false,
            steps: []               // { id, name, text, source, fired_round }
        };
    }

    function stepBook() {
        var st = story();
        if (!st) return null;
        if (!isObject(st.step_book) || st.step_book.v !== 1) { st.step_book = blankStepBook(); seedDefaults('step', st.step_book); }
        var sb = st.step_book;
        if (!isArray(sb.steps)) sb.steps = [];
        if (typeof sb.wish !== 'string') sb.wish = '';
        if (typeof sb.analysis !== 'string') sb.analysis = '';
        if (typeof sb.want !== 'number') sb.want = STEP_DEFAULT_N;
        if (typeof sb.per_step !== 'number') sb.per_step = 1;
        if (sb.link !== 'fresh') sb.link = 'follow';
        if (typeof sb.cursor !== 'number') sb.cursor = -1;
        if (typeof sb.served !== 'number') sb.served = 0;
        if (typeof sb.s_round !== 'number') sb.s_round = 0;
        return sb;
    }

    function currentStep(sb) {
        if (!sb || sb.cursor < 0 || sb.cursor >= sb.steps.length) return null;
        return sb.steps[sb.cursor];
    }

    function stepPer(sb) {
        return clamp(parseInt(sb.per_step, 10) || 1, 1, 9);
    }

    /* ---- 第五条注入通道：贴耳（depth 0） ----
     * 线索在 depth、幕本在 depth+1；步骤固定 depth 0——它就是要贴在生成前的最后一句。
     * 这里不读「注入深度」设置：那个数是给第一幕调的，步骤的位置是设计本身，不是偏好。 */

    function stepInject(text) {
        var c = ctx();
        if (!isOn()) text = '';   // 总电闸（底层）
        try { c.setExtensionPrompt(INJECT_KEY_STEP, text, 1, 0, false, 0); }
        catch (e) {
            try { c.setExtensionPrompt(INJECT_KEY_STEP, text, 1, 0); }
            catch (e2) { log('✗ 步骤注入口调用失败：' + (e2 && e2.message || e2)); }
        }
        noteOnAir(INJECT_KEY_STEP, text, 0);
    }
    function stepClearInjection() { stepInject(''); }

    function stepText(sb, idx) {
        var s = sb.steps[idx];
        if (!s) return '';
        var parts = ['【本回合剧情步骤 · 贴耳】'];
        parts.push('第 ' + (idx + 1) + '/' + sb.steps.length + ' 步' + (trim(s.name) ? (' · ' + trim(s.name)) : ''));
        var prev = idx > 0 ? sb.steps[idx - 1] : null;
        if (prev && trim(prev.name)) parts.push('（上一步已经演过：' + trim(prev.name) + '）');
        parts.push(trim(s.text));
        parts.push('');
        parts.push(STEP_TRAILER);
        return parts.join('\n');
    }

    function stepInjectCurrent() {
        var sb = stepBook();
        if (!sb) return;
        var cur = currentStep(sb);
        if (!sb.on || !cur || !trim(cur.text)) return stepClearInjection();
        var text = stepText(sb, sb.cursor);
        if (hasResidualMacro(text)) {
            actLog('⚠ 第 ' + (sb.cursor + 1) + ' 步里有残留宏，已拦下改为空注入。请检查这一步的文字。');
            return stepClearInjection();
        }
        var prev = sb.cursor > 0 && sb.steps[sb.cursor - 1];
        var leak = forbidLeakCheck(cur.text) || forbidLeakCheck(cur.name) || (prev && forbidLeakCheck(prev.name));
        if (leak) {
            actLog('✗ 第 ' + (sb.cursor + 1) + ' 步的文字和第一幕的秘密重合（' + leak + '），已拦下，没有贴给演员。改掉重合的字它会自己重新贴上。');
            return stepClearInjection();
        }
        stepInject(text);
    }

    /* ---- 生命周期 ---- */

    /* 换步。force 允许后退（只有手动「上一步」会传）。idx === steps.length 表示走完。 */
    function gotoStep(idx, why, force) {
        var sb = stepBook();
        if (!sb || !sb.on) return false;
        if (idx < 0 || idx > sb.steps.length) return false;
        if (!force && idx <= sb.cursor) return false;
        var from = currentStep(sb);
        if (idx >= sb.steps.length) {
            // 走完：撤下，演员回到只有幕本的状态
            sb.on = false;
            sb.finished = true;
            sb.cursor = sb.steps.length - 1;
            sb.served = 0;
            sb.used = false;
            stepClearInjection();
            actLog('第 ' + sb.s_round + ' 轮：' + (from ? ('「' + from.name + '」演过，') : '') + '步骤全部走完，导演退场——演员回到只有幕本的状态。' + (why ? ('（' + why + '）') : ''));
            toast('🎬 这段戏走完了', 'info');
            saveStory();
            return true;
        }
        sb.cursor = idx;
        sb.served = 0;
        sb.used = false;
        sb.finished = false;
        var to = currentStep(sb);
        to.fired_round = sb.s_round;
        stepInjectCurrent();
        actLog('第 ' + sb.s_round + ' 轮：'
            + (from && from !== to ? ('「' + from.name + '」撤下，') : '')
            + '贴上第 ' + (idx + 1) + '/' + sb.steps.length + ' 步「' + to.name + '」'
            + (why ? ('——' + why) : '') + '。');
        saveStory();
        return true;
    }

    function stepStart() {
        if (powerGate()) return;
        var sb = stepBook();
        if (!sb) return toast('请先打开一个聊天', 'warning');
        if (!sb.steps.length) return toast('还没有步骤——先「想成步骤」或手写几步', 'warning');
        for (var i = 0; i < sb.steps.length; i++) {
            if (!trim(sb.steps[i].text)) return toast('第 ' + (i + 1) + ' 步还是空的，补上或删掉再开始', 'warning');
        }
        sb.on = true;
        sb.finished = false;
        sb.cursor = -1;
        sb.s_round = 0;
        sb.served = 0;
        sb.used = false;
        actLog('🎬 开始推进：共 ' + sb.steps.length + ' 步，每步 ' + stepPer(sb) + ' 轮。第一步当场贴上，你下一条消息的回复就演它。');
        gotoStep(0, '开场');
        toast('🎬 第一步已贴上', 'success');
        renderStepPanel(true);
    }

    function stepStop(silent) {
        var sb = stepBook();
        if (!sb) return;
        var was = sb.on;
        sb.on = false;
        sb.served = 0;
        sb.used = false;
        stepClearInjection();
        saveStory();
        if (!silent && was) actLog('⏹ 步骤停在第 ' + (sb.cursor + 1) + ' 步，已撤下。步骤保留，「开始推进」从头再来。');
        renderStepPanel(true);
    }

    function stepNext() {
        if (powerGate()) return;
        var sb = stepBook();
        if (!sb || !sb.on) return toast('先「开始推进」', 'warning');
        gotoStep(sb.cursor + 1, '你手动跳过');
        renderStepPanel(true);
    }

    function stepBack() {
        if (powerGate()) return;
        var sb = stepBook();
        if (!sb || !sb.on) return;
        if (sb.cursor <= 0) return toast('已经是第一步了', 'info');
        gotoStep(sb.cursor - 1, '你手动退回', true);
        renderStepPanel(true);
    }

    /* 你发消息：结算上一位。当前步被生成用过 → 本步多服务了一个回复位；
     * 服务够「每步几轮」就换下一步。没用过（你连发）→ 原地不动，不吞步。 */
    function stepOnUserMessage() {
        var sb = stepBook();
        if (!sb || !sb.on) return;
        sb.s_round += 1;
        var cur = currentStep(sb);
        if (!cur) { saveStory(); return; }
        if (sb.used) {
            sb.served += 1;
            sb.used = false;
        }
        if (sb.served >= stepPer(sb)) {
            gotoStep(sb.cursor + 1, stepPer(sb) > 1 ? ('演满 ' + stepPer(sb) + ' 轮') : '');
        }
        saveStory();
        renderStepPanel();
    }

    /* 回复落地：当前步被用过一次。重抽再落地还是「用过」，不会多算一个回复位。 */
    function stepOnAiMessage() {
        var sb = stepBook();
        if (!sb || !sb.on || !currentStep(sb)) return;
        if (!sb.used) { sb.used = true; saveStory(); }
        renderStepPanel();
    }

    function stepOnChatChanged() {
        stepClearInjection();
        if (!isOn()) return;   // 总电闸：只清不挂
        var sb = stepBook();
        if (!sb || !sb.on) return;
        stepInjectCurrent();
    }

    /* ---- 步骤增删改 ---- */

    function blankStep(name, text, source) {
        return {
            id: uid('step'),
            name: trim(name).slice(0, 24),
            text: trim(text).slice(0, STEP_FIELD_MAX),
            source: source || 'hand',
            fired_round: null
        };
    }

    function addStep(name, text) {
        var sb = stepBook();
        if (!sb) return toast('请先打开一个聊天', 'warning');
        text = trim(text);
        if (!text) return toast('这一步要演什么，先写一句', 'warning');
        if (sb.steps.length >= STEP_MAX) return toast('最多 ' + STEP_MAX + ' 步，够细了', 'warning');
        var leak = forbidLeakCheck(text);
        if (leak) return toast('这一步里有和第一幕秘密重合的字（' + leak + '），会当场把秘密贴给演员。改成只写这一回合发生的事。', 'warning');
        name = trim(name) || ('第 ' + (sb.steps.length + 1) + ' 步');
        sb.steps.push(blankStep(name, text, 'hand'));
        if (sb.finished) sb.finished = false;
        saveStory();
        actLog('追加一步：' + name + '（共 ' + sb.steps.length + ' 步）。');
        renderStepPanel(true);
    }

    function removeStep(id) {
        var sb = stepBook();
        if (!sb) return;
        if (sb.on) return toast('正在推进，先「停」才能删步', 'warning');
        for (var i = 0; i < sb.steps.length; i++) {
            if (sb.steps[i].id === id) {
                var nm = sb.steps[i].name;
                sb.steps.splice(i, 1);
                if (sb.cursor >= sb.steps.length) sb.cursor = sb.steps.length - 1;
                saveStory();
                actLog('删掉一步：' + nm + '。');
                renderStepPanel(true);
                return;
            }
        }
    }

    function moveStep(id, dir) {
        var sb = stepBook();
        if (!sb) return;
        if (sb.on) return toast('正在推进，先「停」才能调序', 'warning');
        var from = -1, i;
        for (i = 0; i < sb.steps.length; i++) if (sb.steps[i].id === id) { from = i; break; }
        if (from < 0) return;
        var to = from + dir;
        if (to < 0 || to >= sb.steps.length) return;
        var t = sb.steps[from]; sb.steps[from] = sb.steps[to]; sb.steps[to] = t;
        saveStory();
        renderStepPanel(true);
    }

    /* ---- 想成步骤：想玩什么 → 【分析】→ N 步（切星连接，真流式）---- */

    var stepSplitState = { running: false };

    /* 流式期间面板上显示的那一段：【步骤】之前的全部（去掉「【分析】」标题行）。
     * JSON 一旦开始出现就截住——步骤不流式给看，落账后整齐地列出来。 */
    function stepAnalysisPart(partial) {
        var t = String(partial || '');
        var cut = t.length;
        var k1 = t.indexOf('【步骤】');
        var k2 = t.search(/\{\s*"steps"/);
        if (k1 >= 0) cut = Math.min(cut, k1);
        if (k2 >= 0) cut = Math.min(cut, k2);
        var head = t.slice(0, cut);
        head = head.replace(/^\s*```\w*\s*/, '').replace(/^\s*【分析】\s*/, '');
        return trim(head).slice(0, STEP_ANALYSIS_MAX);
    }

    function parseStepsJson(rawText, want) {
        var raw = trim(rawText).replace(/^```(?:json)?/i, '').replace(/```$/, '');
        assertNotUpstreamRefusal(raw);
        // 先找 "steps" 键，从它前面最近的 { 起恢复——分析段里若碰巧有花括号，不会被它带偏
        var k = raw.lastIndexOf('"steps"');
        var from = k >= 0 ? Math.max(0, raw.lastIndexOf('{', k)) : 0;
        var jsonText = recoverJsonObject(raw.slice(from)) || recoverJsonObject(raw);
        var data = null;
        if (jsonText) { try { data = JSON.parse(jsonText); } catch (e) { data = null; } }
        if (!data) throw new Error('模型输出里没有可解析的 {"steps":[...]}（末 80 字）：' + raw.slice(-80));
        var list = data.steps;
        if (!isArray(list)) throw new Error('模型输出里没有 steps 数组。');
        var out = [];
        var leaked = 0, leakedPlay = 0;
        for (var i = 0; i < list.length; i++) {
            var s = list[i] || {};
            var text = trim(typeof s === 'string' ? s : s.text);
            if (!text) continue;
            var name = trim(s.name) || ('第 ' + (out.length + 1) + ' 步');
            if (hasResidualMacro(name + text)) continue;
            var st = blankStep(name, text, 'compiled');
            // 步骤是原样贴给演员的：撞上第一幕的秘密就等于当场泄底。只清这一步的正文，不废整批。
            if (forbidLeakCheck(st.text)) { st.text = ''; leaked++; }
            out.push(st);
            if (out.length >= STEP_MAX) break;
        }
        if (!out.length) throw new Error('一步都没切出来，整批作废。');
        var warn = [];
        if (want > 0 && out.length > want) { out = out.slice(0, want); warn.push('模型多给了几步，已截到 ' + want + ' 步'); }
        if (want > 0 && out.length < want) warn.push('要 ' + want + ' 步，模型只给了 ' + out.length + ' 步——可以手写补，或重想');
        if (leaked) warn.push('有 ' + leaked + ' 步写进了第一幕的秘密，正文已清空，请自己补写');
        return { steps: out, analysis: stepAnalysisPart(raw.slice(0, from || raw.length)), warnings: warn };
    }

    /* 切步的料：角色卡、user 人设、世界书、总脉络（幕本大纲）、当前幕、最近正文。
     * 「另起一段」时正文只取一小截——够知道故事停在哪就行，多给就是把上一段塞回去。 */
    function stepGatherMaterials(sb) {
        var fresh = sb.link === 'fresh';
        var m = { card: '', persona: '', world: '', story: '', outline: '', act: null };
        m.card = characterCardText(READ_FUSE.card);
        m.persona = userPersonaText(READ_FUSE.persona);
        // 「另起一段」的 1500 字不是省 token，是设计：多给就是把上一段戏塞回来。这一处不放开。
        m.story = fresh ? recentStoryText(8, 1500).text : recentStoryText(24, READ_FUSE.story).text;
        var ab = actBook();
        if (ab) {
            m.outline = trim(ab.outline);
            m.act = ab.locked ? currentAct(ab) : null;
        }
        return readCharacterWorldBooks(READ_FUSE.world).then(function (wb) {
            m.world = (wb && wb.text) || '';
            return m;
        }, function () { return m; });
    }

    function stepUserPrompt(sb, materials, act) {
        var fresh = sb.link === 'fresh';
        if (act === undefined) act = materials.act || null;
        var parts = [];
        parts.push('【玩家想玩的这段戏】\n' + trim(sb.wish));
        parts.push('【要切成几步】\n严格 ' + sb.want + ' 步，不多不少。一步一轮：每一步就是一回合里世界发生的那件事——只给事件和谁知道什么，不写任何一方的反应。');
        parts.push('【怎么接】\n' + (fresh
            ? '另起一段。上一段戏已经演完了，这一段换地方或跳时间都行，第一步就是转场本身。不要把上一段的人、地点、话题接进来。'
            : '接着现场。第一步从正文停下的地方开始，同一个地点、同一个时刻。'));
        if (materials.outline) parts.push('【总脉络（玩家写的整个故事走向，这段戏要在它里面）】\n' + materials.outline);
        if (act) {
            var a = ['【这段戏所在的大阶段（幕本，只作参考）】', '阶段：' + trim(act.name)];
            if (trim(act.play)) a.push(trim(act.play));
            if (trim(act.forbid)) a.push('这一阶段的边界（步骤不能越过）：' + trim(act.forbid));
            parts.push(a.join('\n'));
        }
        if (materials.card) parts.push('【角色与开场设定】\n' + materials.card);
        if (materials.persona) parts.push('【user 的人设】\n' + materials.persona);
        if (materials.world) parts.push('【世界书（这个世界有什么人、什么地方、什么规矩——事件从这里长）】\n' + materials.world);
        if (materials.story) parts.push('【最近正文】\n' + materials.story
            + '\n\n' + (fresh
                ? '这段正文只用来知道故事此刻停在哪、已经定下了哪些事实。它是上一段戏的尾巴，不是这一段的素材——不要呼应它，不要延续它的话题。'
                : '这段正文用来知道此刻的处境：在哪、什么时候、手里有什么。第一步从这里长出来。已经演过的事不要再演一遍。'));
        parts.push('先写【分析】，再写【步骤】。输出 {"steps":[{"name":"","text":""}]}，严格 ' + sb.want + ' 步。');
        return parts.join('\n\n');
    }

    function stepSplit() {
        var sb = stepBook();
        var st = story();
        if (!sb || !st) return Promise.reject(new Error('请先打开一个聊天。'));
        if (stepSplitState.running) return Promise.reject(new Error('正在想，稍等。'));
        if (!trim(sb.wish)) return Promise.reject(new Error('还没说想玩什么——先在上面写一句。'));
        if (sb.on) return Promise.reject(new Error('正在推进。先「停」，再重想。'));
        sb.want = clamp(parseInt(sb.want, 10) || STEP_DEFAULT_N, STEP_MIN, STEP_MAX);

        stepSplitState.running = true;
        setStepSplitUi(true, '正在读现场、开始想……', '');
        var homeToken = chatToken();
        var lastPaint = 0;
        function assertHome() {
            if (chatChangedSince(homeToken)) throw new Error('想步骤期间切换了聊天，本次作废。');
        }
        return Promise.resolve().then(function () {
            assertHome();
            return stepGatherMaterials(sb);
        }).then(function (materials) {
            assertHome();
            return callCompilerApi(
                buildPrompt('steps', st),
                stepUserPrompt(sb, materials),
                function (chars, reasoningChars, partial) {
                    // 流式：把分析段实时摊出来。最多每 120ms 画一次，别把 iOS 的 WebView 画死
                    var now = Date.now();
                    if (now - lastPaint < 120) return;
                    lastPaint = now;
                    var live = typeof partial === 'string' ? stepAnalysisPart(partial) : '';
                    var jsonStarted = typeof partial === 'string' && /【步骤】|\{\s*"steps"/.test(partial);
                    var state = chars > 0
                        ? ((jsonStarted ? '分析写完了，正在切步……' : '模型在想……') + '已接收 ' + chars + ' 字')
                        : (reasoningChars > 0 ? ('模型在内部思考（' + reasoningChars + ' 字）……') : '等模型开口……');
                    setStepSplitUi(true, state, live);
                },
                'act_api'
            );
        }).then(function (raw) {
            assertHome();
            var res = parseStepsJson(raw, sb.want);
            var fresh = stepBook();
            fresh.steps = res.steps;
            fresh.analysis = res.analysis;
            fresh.cursor = -1;
            fresh.finished = false;
            fresh.served = 0;
            fresh.used = false;
            saveStory();
            actLog('🎬 想成 ' + res.steps.length + ' 步：' + res.steps.map(function (s) { return s.name; }).join(' → ') + '。过一眼再「开始推进」。');
            for (var i = 0; i < res.warnings.length; i++) actLog('⚠ ' + res.warnings[i] + '。');
            toast('想成 ' + res.steps.length + ' 步', 'success');
            stepSplitState.running = false;
            setStepSplitUi(false, '', res.analysis);
            renderStepPanel(true);
        }).catch(function (err) {
            stepSplitState.running = false;
            var msg = (err && err.message) || String(err);
            setStepSplitUi(false, '', null);
            if (!chatChangedSince(homeToken)) actLog('✗ 想步骤失败：' + msg);
            toast('想步骤失败：' + msg, 'error');
            renderStepPanel(true);
            throw err;
        });
    }

    /* live：字符串 = 覆盖分析区；null = 不动分析区 */
    function setStepSplitUi(running, text, live) {
        $('#lcl2_step_split').prop('disabled', running);
        $('#lcl2_step_split_state').text(text || '');
        syncFloater();
        var $live = $('#lcl2_step_live');
        if ($live.length) {
            $live.toggleClass('lcl2-streaming', !!running);
            if (typeof live === 'string') $live.text(live || (running ? '' : '（还没有分析）'));
            if (running) $('#lcl2_step_think').prop('open', true);
        }
    }

    /* ---- 面板 ---- */

    var stepListDirty = false;

    function renderStepPanel(force) {
        if (panelClosed()) { syncFloater(); return; }
        var $host = $('#lcl2_step_list');
        if (!$host.length) return;
        var sb = stepBook();
        if (!sb) { $host.html('<div class="lcl2-dim">（请先打开一个聊天）</div>'); $('#lcl2_step_status').text(''); return; }

        var cur = currentStep(sb);
        var status;
        if (sb.on && cur) status = '🎬 第 ' + (sb.cursor + 1) + '/' + sb.steps.length + ' 步「' + cur.name + '」贴着 · 本步已演 ' + sb.served + '/' + stepPer(sb) + ' 轮' + (sb.used ? '（这一回合已演出，你再发言换下一步）' : '');
        else if (sb.finished && sb.steps.length) status = '🎬 走完了。' + sb.steps.length + ' 步，' + sb.s_round + ' 轮。导演已退场。';
        else if (sb.steps.length) status = '还没开始 · 已有 ' + sb.steps.length + ' 步';
        else status = '';
        $('#lcl2_step_status').text(status).toggle(!!status);

        fillIfIdle('#lcl2_step_wish', sb.wish);
        fillIfIdle('#lcl2_step_want', sb.want);
        fillIfIdle('#lcl2_step_per', stepPer(sb));
        $('input[name=lcl2_step_link][value=' + (sb.link === 'fresh' ? 'fresh' : 'follow') + ']').prop('checked', true);
        if (!stepSplitState.running && !$('#lcl2_step_live').hasClass('lcl2-streaming')) {
            $('#lcl2_step_live').text(sb.analysis || '（还没有分析）');
        }
        $('#lcl2_step_split').prop('disabled', sb.on || stepSplitState.running);
        $('#lcl2_step_go').prop('disabled', sb.on || !sb.steps.length || stepSplitState.running).text(sb.finished && !sb.on ? '▶ 再走一遍' : '▶ 开始推进');
        $('#lcl2_step_more').toggle(!!(sb.finished && !sb.on && sb.steps.length)).prop('disabled', stepSplitState.running);
        $('#lcl2_step_next').prop('disabled', !sb.on);
        $('#lcl2_step_back').prop('disabled', !sb.on || sb.cursor <= 0);
        $('#lcl2_step_stop').prop('disabled', !sb.on);

        if (!force && $host.find('textarea:focus, input:focus').length) { stepListDirty = true; return; }
        stepListDirty = false;

        if (!sb.steps.length) {
            $host.html('<div class="lcl2-dim">（还没有步骤。上面说清楚想玩什么，点「想成步骤」；或者在下面自己一步一步写。每一轮只有一步会贴给演员。）</div>');
            return;
        }
        var html = '';
        for (var i = 0; i < sb.steps.length; i++) {
            var s = sb.steps[i];
            var isCur = sb.on && i === sb.cursor;
            var isPast = (sb.on && i < sb.cursor) || (sb.finished && !sb.on);
            var badge = isCur ? '<span class="lcl2-badge lcl2-badge-active">贴着</span>'
                : isPast ? '<span class="lcl2-badge lcl2-badge-used">已过</span>'
                    : '<span class="lcl2-badge">待上</span>';
            // 类名不能借幕本的（lcl2-act-f / -move / -del）：那几个类上绑着幕本的处理器，
            // 借了就会连带触发——开演后点步骤的 ✕ 会弹「已开演，先收起」的假提示。样式在 CSS 里另配。
            html += '<div class="lcl2-step' + (isCur ? ' lcl2-act-on' : '') + '" data-id="' + esc(s.id) + '">'
                + '<div class="lcl2-clue-head">第 ' + (i + 1) + ' 步 ' + badge
                + (s.source === 'compiled' ? '<span class="lcl2-dim" style="margin-left:6px">想的</span>' : '')
                + (s.fired_round != null && (isCur || isPast) ? '<span class="lcl2-dim" style="margin-left:6px">第 ' + s.fired_round + ' 轮贴上</span>' : '')
                + (sb.on ? '' : '<span class="lcl2-step-move" data-dir="-1" title="上移">↑</span>'
                    + '<span class="lcl2-step-move" data-dir="1" title="下移">↓</span>'
                    + '<span class="lcl2-step-del" title="删掉这一步">✕</span>')
                + '</div>'
                + '<input type="text" class="lcl2-step-f text_pole" data-f="name" value="' + esc(s.name) + '" placeholder="小标题">'
                + '<textarea class="lcl2-step-f text_pole" data-f="text" rows="3" placeholder="这一轮世界里发生的一件事（只给事件，不给反应）"' + (!trim(s.text) ? ' style="border-color:var(--lcl2-danger)"' : '') + '>' + esc(s.text) + '</textarea>'
                + '</div>';
        }
        $host.html(html);
    }

    /* ================================================================
     * 8b. 第四页 · 萤火之罩（v3.17；前身是 v3.8 的「迷雾森林」）
     *
     * 给无限流 / 剧本杀 / 穿越 / 快穿 / 探案。前几页管的是「往你的戏里放东西」，
     * 这一页反过来：是你走进 God 的领域。user 和演员都是棋子，本子在 God 手里——
     * 它布置环境、放线索、降变故，看着棋子走。它是这一局的主持人（DM）。
     *
     * God 每一眼可以做三件事之一：
     *   HOLD   棋自己走得动，不动
     *   换一处 出口条件落地了：给上一处结账，点亮下一处（环境卡，常驻）
     *   落一手 往这一处里放一件事：线索 / 变故 / 灾难（贴耳，占一个回复位）
     *
     * 探案：勾了「藏一桩案子」，入罩时 God 先照角色卡自己编一份案卷（谁、怎么做的、为什么、证据链），
     * 藏起来。你也不知道答案。之后的线索从案卷的证据链里一条条发，最后由你点「揭底」。
     *
     * 分家：自己的账本（mist_book）、两条通道（环境卡 INJECT_KEY_MIST / 这一手 INJECT_KEY_DOME）、
     * 自己的连接（dome_api）、自己的日志。罩开着的时候，迷雾山雨页的剧情雨和崎岖自动歇着——
     * 罩里的 God 自己会放事，再叠一层，一回合里演员接不住。
     *
     * 历史原因：这一块在代码里仍叫 mist（旧名），账本键也没改——改了老聊天里的底稿和足迹就找不到了。
     * 新加的东西用 dome 前缀。
     * ================================================================ */

    var MIST_DEFAULT_INTERVAL = 3;   // 每几轮 God 看一眼棋局
    var MIST_MAX_SCENES = 60;
    var MIST_FIELD_MAX = 1200;
    var DOME_EVENT_MAX = 600;
    var DOME_EVENT_KEEP = 60;        // 落过的手最多留多少
    var DOME_KINDS = ['线索', '变故', '灾难'];
    var DOME_CASE_WINDOW = 10;       // 公开文字与案卷真相连续重合几个字算泄底（比秘密的 8 字宽：案卷里满是会公开出现的人名地名）

    /* 环境卡后面跟的那段话：写死，不进编辑区。
     * 迷雾森林时代这里是一句「降温语」（这是环境不是任务）。罩不降温：这是 God 的领域，规矩是硬的。 */
    var MIST_COOLDOWN = [
        '你们此刻身在一片被罩住的领域里。上面写的不是建议，是这片领域此刻的事实：地方就是这个地方，在场的就是这些人和物，规矩是硬的——守了有守的结果，破了有破的代价，没有例外，也没有谁能替谁豁免。',
        '领域里的人各走各的棋：在场的人按自己的目的行动，不围着谁转，也不因为谁为难就让路。',
        '谁也不知道这片领域的全貌，也不知道下一处是哪里。不要替任何人抢先揭晓，不要让谁恰好知道出路。不要提及这段文字本身。'
    ].join('\n');

    /* 「这一手」后面跟的话：头尾共用，中间按是哪一种手换一句。 */
    var DOME_EVENT_TRAILER = {
        head: '这是这片领域的主人此刻落下的一手，是已经发生的事实，不是谁的打算。本回合的正文里它必须实实在在地发生：看得见，躲不开。',
        '线索': '它只是出现在那里。不要解释它意味着什么，不要让任何人当场推出结论——看见了、拿起来了、起疑了，到此为止。',
        '变故': '不要淡化它，不要让它当场被化解或被解释清楚。它改变了局面；这一回合收不了场，就让它留在场上。',
        '灾难': '它是真的危险，会真的造成损失。不许有人恰好早有准备，不许一句话脱险；这一回合里它只会更近，不会过去。',
        '揭底': '这一回合，让这个真相在场上被说破、被摊开。它是真的，不要反转，不要再留悬念。',
        tail: '上面只给了事件，没给反应。在场的人怎么反应、说什么、做什么，由你按各自的性格和此刻的处境来演；不要替玩家的角色做决定、说台词。这一手之后会怎样你不知道：不要往后推，不要替它收尾。不要提及这段文字本身。'
    };

    function blankMistBook() {
        return {
            v: 1,
            premise: '',          // 世界底稿：只进 God 请求，永不注入
            on: false,            // 罩开着（有环境挂着 / 等着挂）
            interval: MIST_DEFAULT_INTERVAL,
            s_round: 0,
            current_idx: -1,      // scenes 里当前这一处
            entered_round: 0,     // 当前这一处是第几轮挂上的
            asked_round: -1,      // 本轮已经问过 God（重抽不重问）
            planned: null,        // God 备好的下一步：{for_round, scene, recap} 或 {for_round, event}——下一条玩家消息时落下
            scenes: [],           // { id, name, env, cast, rules, exit, entered_round, left_round, recap }
            event: null,          // 贴在演员耳边的这一手：{ id, kind, name, text, round, scene }
            event_used: false,    // 这一手被至少一次生成用过
            events: [],           // 落过的手
            case_on: false,       // 这一局藏一桩案子
            casefile: null,       // God 编的案卷：{ title, hook, truth, evidence[], oneline, made_round }——只进 God 请求
            case_revealed: false,
            ledger: []
        };
    }

    function mistBook() {
        var st = story();
        if (!st) return null;
        if (!isObject(st.mist_book) || st.mist_book.v !== 1) { st.mist_book = blankMistBook(); seedDefaults('dome', st.mist_book); }
        var mb = st.mist_book;
        if (!isArray(mb.scenes)) mb.scenes = [];
        if (!isArray(mb.ledger)) mb.ledger = [];
        if (!isArray(mb.events)) mb.events = [];
        if (typeof mb.premise !== 'string') mb.premise = '';
        if (typeof mb.interval !== 'number') mb.interval = MIST_DEFAULT_INTERVAL;
        if (typeof mb.current_idx !== 'number') mb.current_idx = -1;
        if (typeof mb.entered_round !== 'number') mb.entered_round = 0;
        if (typeof mb.asked_round !== 'number') mb.asked_round = -1;
        if (!isObject(mb.event)) mb.event = null;
        if (!isObject(mb.casefile) || !trim(mb.casefile.truth)) mb.casefile = null;
        if (!isObject(mb.planned) || (!isObject(mb.planned.scene) && !isObject(mb.planned.event))) mb.planned = null;
        return mb;
    }

    /* 罩开着没有。只读，不建账本——给迷雾山雨页的雨和坎问「我该不该歇着」用。 */
    function domeOn() {
        var st = story();
        return !!(st && isObject(st.mist_book) && st.mist_book.on);
    }

    function currentScene(mb) {
        if (!mb || mb.current_idx < 0 || mb.current_idx >= mb.scenes.length) return null;
        return mb.scenes[mb.current_idx];
    }

    function mistStayed(mb) {
        return Math.max(0, (parseInt(mb.s_round, 10) || 0) - (parseInt(mb.entered_round, 10) || 0));
    }

    function mistLog(msg) {
        var mb = mistBook();
        if (!mb) return;
        pushLog(mb.ledger, msg);
        saveStory();
        renderLogSoon();
        noteAlert('dome', msg);
    }

    /* ---- 通道一：此刻所在（环境卡，常驻） ---- */

    function mistInject(text) {
        var c = ctx();
        var depth = clamp(parseInt(settings().depth, 10) || 1, 0, 20);
        if (!isOn()) text = '';   // 总电闸（底层）
        try { c.setExtensionPrompt(INJECT_KEY_MIST, text, 1, depth + 1, false, 0); }
        catch (e) {
            try { c.setExtensionPrompt(INJECT_KEY_MIST, text, 1, depth + 1); }
            catch (e2) { log('✗ 环境注入口调用失败：' + (e2 && e2.message || e2)); }
        }
        noteOnAir(INJECT_KEY_MIST, text, depth + 1);
    }
    function mistClearInjection() { mistInject(''); }

    /* 环境卡正文。只给公开的四栏；「出口条件」是 God 和你的，不进演员上下文——
     * 给了演员就等于告诉它这一处怎么通关。 */
    function mistSceneText(sc) {
        var parts = ['【萤火之罩 · 此刻所在】'];
        if (trim(sc.name)) parts.push('地方：' + trim(sc.name));
        if (trim(sc.env)) parts.push('环境：' + trim(sc.env));
        if (trim(sc.cast)) parts.push('在场：' + trim(sc.cast));
        if (trim(sc.rules)) parts.push('规矩：' + trim(sc.rules));
        parts.push('');
        parts.push(MIST_COOLDOWN);
        return parts.join('\n');
    }

    /* 公开文字里有没有把案卷的真相原样带出来。只读账本。 */
    function domeCaseLeak(text) {
        var st = story();
        var cf = st && isObject(st.mist_book) ? st.mist_book.casefile : null;
        return guardedFragment(text, cf && cf.truth, DOME_CASE_WINDOW);
    }

    function domeSceneCaseLeak(sc) {
        if (!sc) return null;
        return domeCaseLeak(sc.name) || domeCaseLeak(sc.env) || domeCaseLeak(sc.cast) || domeCaseLeak(sc.rules);
    }

    function mistInjectScene(sc) {
        if (!sc) return mistClearInjection();
        var text = mistSceneText(sc);
        if (hasResidualMacro(text)) {
            mistLog('⚠ 环境卡里有残留宏，已拦下改为空注入。请检查这一处的文字。');
            return mistClearInjection();
        }
        var leak = sceneLeak(sc);
        if (leak) {
            mistLog('✗ 这一处的环境卡和第一幕的秘密重合（' + leak + '），已拦下，没有挂给演员。改掉重合的字它会自己重新挂上。');
            return mistClearInjection();
        }
        var caseLeak = domeSceneCaseLeak(sc);
        if (caseLeak) {
            mistLog('✗ 这一处的环境卡把案卷的真相带出来了（' + caseLeak + '），已拦下，没有挂给演员。改掉重合的字它会自己重新挂上。');
            return mistClearInjection();
        }
        mistInject(text);
    }

    /* ---- 通道二：这一手（贴耳 depth 0，占一个回复位） ---- */

    function domeInject(text) {
        var c = ctx();
        if (!isOn()) text = '';   // 总电闸（底层）
        try { c.setExtensionPrompt(INJECT_KEY_DOME, text, 1, 0, false, 0); }
        catch (e) {
            try { c.setExtensionPrompt(INJECT_KEY_DOME, text, 1, 0); }
            catch (e2) { log('✗ 罩内这一手的注入口调用失败：' + (e2 && e2.message || e2)); }
        }
        noteOnAir(INJECT_KEY_DOME, text, 0);
    }
    function domeClearInjection() { domeInject(''); }

    function domeEventText(ev) {
        var kind = DOME_EVENT_TRAILER[ev.kind] ? ev.kind : '变故';
        var parts = ['【萤火之罩 · ' + (kind === '揭底' ? '真相' : '这一手') + ' · 此刻落下】'];
        var head = trim(ev.name);
        if (kind !== '揭底') head += (head ? '　' : '') + '（' + kind + '）';
        if (head) parts.push(head);
        parts.push(trim(ev.text));
        parts.push('');
        parts.push(DOME_EVENT_TRAILER.head);
        parts.push(DOME_EVENT_TRAILER[kind]);
        parts.push(DOME_EVENT_TRAILER.tail);
        return parts.join('\n');
    }

    function domeEventLeak(ev) {
        if (!ev) return null;
        return forbidLeakCheck(ev.text) || forbidLeakCheck(ev.name);
    }

    function domeInjectEvent() {
        var mb = mistBook();
        if (!mb) return;
        var ev = mb.event;
        if (!mb.on || !ev || !trim(ev.text)) return domeClearInjection();
        var text = domeEventText(ev);
        if (hasResidualMacro(text)) {
            mistLog('⚠ 这一手里有残留宏，已拦下改为空注入。请检查它的文字。');
            return domeClearInjection();
        }
        var leak = domeEventLeak(ev);
        if (leak) {
            mistLog('✗ 这一手的文字和第一幕的秘密重合（' + leak + '），已拦下，没有贴给演员。改掉重合的字它会自己重新贴上。');
            return domeClearInjection();
        }
        // 揭底那一手说的就是真相，不查案卷；别的手不许把真相原样带出来
        var caseLeak = ev.kind === '揭底' ? null : (domeCaseLeak(ev.text) || domeCaseLeak(ev.name));
        if (caseLeak) {
            mistLog('✗ 这一手把案卷的真相带出来了（' + caseLeak + '），已拦下，没有贴给演员。改掉重合的字它会自己重新贴上。');
            return domeClearInjection();
        }
        domeInject(text);
    }

    /* ---- God：提示词、解析、安检 ---- */

    function domeCaseText(cf) {
        var lines = ['案名：' + (trim(cf.title) || '（未命名）')];
        if (trim(cf.hook)) lines.push('案由（公开的那部分）：' + trim(cf.hook));
        lines.push('真相：' + trim(cf.truth));
        var ev = isArray(cf.evidence) ? cf.evidence : [];
        if (ev.length) lines.push('证据链（由浅入深）：\n' + ev.map(function (e, i) { return '  ' + (i + 1) + '. ' + e; }).join('\n'));
        return lines.join('\n');
    }

    function mistUserPrompt(mb, materials, cur, recentText, mode) {
        var parts = [], i;
        parts.push('【世界底稿（只有你看得到）】\n' + (trim(mb.premise) || '（玩家没写底稿。按角色卡与最近正文里的世界类型来布局。）'));
        if (materials.card) parts.push('【角色与开场设定】\n' + materials.card);
        if (materials.persona) parts.push('【user 的人设】\n' + materials.persona);
        if (materials.world) parts.push('【世界环境素材】\n' + materials.world);
        if (mb.casefile) {
            parts.push('【案卷（只有你看得到；玩家和两位主角都不知道）】\n' + domeCaseText(mb.casefile)
                + (mb.case_revealed ? '\n（玩家已经揭底：真相公开了。这一局可以收尾，不要再放线索。）'
                    : '\n线索从证据链里发：发过的不重发，由浅入深，一次只给一条，别一口气给完。真相本身绝不写进任何公开的字里。'));
        } else if (mb.case_on) {
            parts.push('【这一局要藏一桩案子，但案卷还没编好】\n先按世界底稿布局，不要自己临时编真相。');
        }
        var trail = [];
        for (i = 0; i < mb.scenes.length; i++) {
            if (i === mb.current_idx) continue;
            var s = mb.scenes[i];
            trail.push((i + 1) + '. ' + s.name + (trim(s.recap) ? ('——' + trim(s.recap)) : ''));
        }
        if (trail.length) parts.push('【走过的地方（不要重复）】\n' + trail.join('\n'));
        // 落过的手：近的给全文，远的只留名字
        var past = mb.events.slice(0);
        if (mb.event && mb.event_used) past.push(mb.event);
        if (past.length) {
            var lines = [], fullFrom = Math.max(0, past.length - 10);
            for (i = 0; i < past.length; i++) {
                var e = past[i];
                if (i < fullFrom) lines.push((i + 1) + '. 〔' + e.kind + '〕' + e.name);
                else lines.push((i + 1) + '. ' + (e.round != null ? ('第 ' + e.round + ' 轮 · ') : '') + '〔' + e.kind + '〕' + e.name + (trim(e.scene) ? ('（在「' + e.scene + '」）') : '') + '：' + e.text);
            }
            parts.push('【你已经落过的手（从旧到新；不要重复）】\n' + lines.join('\n'));
        }
        if (cur) {
            parts.push('【此刻所在】\n地方：' + cur.name + '\n环境：' + cur.env + '\n在场：' + cur.cast + '\n规矩：' + cur.rules
                + '\n出口条件（只有你看得到）：' + (trim(cur.exit) || '（没写）') + '\n已在此处 ' + mistStayed(mb) + ' 轮');
        }
        parts.push('【最近正文】\n' + (recentText || '（还没有正文）'));
        if (mode === 'first') {
            parts.push('棋子刚入罩。布第一处：它要接得上角色卡和最近正文里他们此刻的处境——不是凭空空降。'
                + (mb.casefile ? '第一处里要把案由摆上台面（只摆公开的那部分）。' : '') + '只能「换一处」，不可 HOLD，不可落手。');
        } else if (mode === 'force') {
            parts.push('玩家决定离开此处。不做判断，直接布下一处，并在 recap 里用一句话记下这一处发生了什么（若是戛然而止就照实写）。只能「换一处」，不可 HOLD，不可落手。');
        } else if (mode === 'act') {
            parts.push('玩家点了「God 落一手」。不做判断，往此刻所在这一处里落一手：线索、变故或灾难，挑此刻最该来的那一种。它会在玩家下一次行动之后落下。只能「落一手」，不可 HOLD，不可换处。');
        } else {
            parts.push('看一眼棋局，三选一：\n· 出口条件在正文里落地了 → 换一处。\n· 没落地，但棋停住了——原地打转、线索断了、太安稳了、没人知道下一步——→ 落一手。上一手还没被接住，就别急着再落。\n· 棋自己走得动 → 只输出 HOLD。');
        }
        return parts.join('\n\n');
    }

    function parseDomeEvent(obj, t) {
        function f(k, max) { return trim(String(obj[k] == null ? '' : obj[k])).slice(0, max); }
        var kind = f('kind', 8);
        var norm = '变故';
        for (var i = 0; i < DOME_KINDS.length; i++) if (kind.indexOf(DOME_KINDS[i]) >= 0) norm = DOME_KINDS[i];
        var ev = { id: uid('dome'), kind: norm, name: f('name', 24), text: f('text', DOME_EVENT_MAX), round: null, scene: '' };
        if (!ev.text) throw new Error('God 这一手没写正文：' + peek(t));
        if (!ev.name) ev.name = '一手';
        if (hasResidualMacro(ev.name + ev.text)) throw new Error('God 这一手里有酒馆宏，安检拦下');
        var leak = domeEventLeak(ev);
        if (leak) throw new Error('God 这一手里有和第一幕秘密重合的字（' + leak + '），安检拦下');
        var caseLeak = (domeCaseLeak(ev.text) || domeCaseLeak(ev.name));
        if (caseLeak) throw new Error('God 这一手把案卷的真相原样写出来了（' + caseLeak + '），安检拦下');
        return ev;
    }

    /* 返回 {hold} / {scene, recap} / {event} */
    function parseMistVerdict(raw) {
        var t = trim(trim(raw).replace(/^```\w*\s*/, '').replace(/\s*```$/, ''));
        if (/^HOLD\b/i.test(t.replace(/^[\s\-*#>「」"']+/, ''))) return { hold: true };
        assertNotUpstreamRefusal(t);
        var jsonText = recoverJsonObject(t) || t;
        var data;
        try { data = JSON.parse(jsonText); }
        catch (e) { throw new Error('God 的回话不是 HOLD 也不是合法 JSON：' + peek(t)); }
        if (!isObject(data)) throw new Error('God 的回话不是一个对象：' + peek(t));
        var move = trim(String(data.move == null ? '' : data.move)).toLowerCase();
        var wantsEvent = move === 'event' || (move !== 'scene' && isObject(data.event) && !isObject(data.scene));
        if (wantsEvent) {
            if (!isObject(data.event)) throw new Error('God 说要落一手，但没给 event：' + peek(t));
            return { event: parseDomeEvent(data.event, t) };
        }
        var sc = isObject(data.scene) ? data.scene : (data.name ? data : null);
        if (!sc) throw new Error('God 的回话里没有 scene 也没有 event：' + peek(t));
        function f(k) { return String(sc[k] == null ? '' : sc[k]).slice(0, MIST_FIELD_MAX); }
        var scene = { id: uid('mist'), name: trim(f('name')), env: trim(f('env')), cast: trim(f('cast')), rules: trim(f('rules')), exit: trim(f('exit')) };
        if (!scene.name || !scene.env) throw new Error('God 发的牌缺「地方」或「环境」：' + peek(t));
        if (hasResidualMacro(mistSceneText(scene))) throw new Error('God 发的牌里有酒馆宏，安检拦下');
        var leak = sceneLeak(scene);
        if (leak) throw new Error('God 发的牌里有和第一幕秘密重合的字（' + leak + '），安检拦下');
        var caseLeak = domeSceneCaseLeak(scene);
        if (caseLeak) throw new Error('God 发的牌把案卷的真相原样写进了公开的栏里（' + caseLeak + '），安检拦下');
        var recap = String(data.recap == null ? '' : data.recap).slice(0, 200);
        return { scene: scene, recap: trim(recap) };
    }

    function parseDomeCase(raw) {
        var t = trim(trim(raw).replace(/^```\w*\s*/, '').replace(/\s*```$/, ''));
        assertNotUpstreamRefusal(t);
        var jsonText = recoverJsonObject(t) || t;
        var data;
        try { data = JSON.parse(jsonText); }
        catch (e) { throw new Error('God 编的案卷不是合法 JSON：' + peek(t)); }
        var d = isObject(data && data['case']) ? data['case'] : data;
        if (!isObject(d)) throw new Error('God 编的案卷不是一个对象：' + peek(t));
        function f(k, max) { return trim(String(d[k] == null ? '' : d[k])).slice(0, max); }
        var evidence = [];
        var src = isArray(d.evidence) ? d.evidence : [];
        for (var i = 0; i < src.length && evidence.length < 16; i++) {
            var line = trim(typeof src[i] === 'string' ? src[i] : (isObject(src[i]) ? (src[i].text || src[i].what || '') : ''));
            if (line) evidence.push(line.slice(0, 300));
        }
        var cf = { title: f('title', 40), hook: f('hook', 400), truth: f('truth', 3000), evidence: evidence, oneline: f('oneline', 120), made_round: 0 };
        if (!cf.truth) throw new Error('案卷里没有真相：' + peek(t));
        if (evidence.length < 3) throw new Error('案卷的证据链太短（' + evidence.length + ' 条），撑不起一局：' + peek(t));
        if (!cf.oneline) cf.oneline = cf.truth.slice(0, 60);
        return cf;
    }

    /* ---- 走 ---- */

    var mistFlight = null;

    function mistGatherMaterials() {
        var m = { card: '', persona: '', world: '', story: '' };
        m.card = characterCardText(READ_FUSE.card);
        m.persona = userPersonaText(READ_FUSE.persona);
        m.story = recentStoryText(12, READ_FUSE.story).text;
        return readCharacterWorldBooks(READ_FUSE.world).then(function (wb) {
            m.world = (wb && wb.text) || '';
            return m;
        }, function () { return m; });
    }

    /* 这一手退场：落过了，记进账，撤下耳边那段话 */
    function retireDomeEvent(mb) {
        var ev = mb.event;
        if (!ev) return;
        mb.events.push(ev);
        if (mb.events.length > DOME_EVENT_KEEP) mb.events.splice(0, mb.events.length - DOME_EVENT_KEEP);
        mb.event = null;
        mb.event_used = false;
        domeClearInjection();
    }

    /* 这一手上台。plays = 它会在第几轮的回复里落下。 */
    function stageDomeEvent(mb, ev, why, plays) {
        var old = mb.event;
        if (old) {
            if (mb.event_used) retireDomeEvent(mb);
            else mistLog('「' + old.name + '」还没落下就被换掉了，不记账。');
        }
        var cur = currentScene(mb);
        ev.round = plays;
        ev.scene = cur ? cur.name : '';
        mb.event = ev;
        mb.event_used = false;
        mb.planned = null;
        domeInjectEvent();
        mistLog('第 ' + plays + ' 轮：God 落一手〔' + ev.kind + '〕「' + ev.name + '」' + (why ? ('——' + why) : '') + '。下一条回复里落下。');
        saveStory();
    }

    /* 换处：给上一处结账（哪轮走的、发生了什么），新的一处挂上、留痕。台上那一手跟着上一处一起收。 */
    function enterScene(mb, scene, recap, why) {
        var from = currentScene(mb);
        if (mb.event) {
            if (mb.event_used) retireDomeEvent(mb);
            else { mb.event = null; mb.event_used = false; domeClearInjection(); }
        }
        if (from) {
            from.left_round = mb.s_round;
            if (recap) from.recap = recap;
        }
        if (mb.scenes.length >= MIST_MAX_SCENES) mb.scenes.shift();
        scene.entered_round = mb.s_round;
        mb.scenes.push(scene);
        mb.current_idx = mb.scenes.length - 1;
        mb.entered_round = mb.s_round;
        mb.planned = null;
        mb.asked_round = -1;
        mistInjectScene(scene);
        mistLog('第 ' + mb.s_round + ' 轮：' + (from ? ('离开「' + from.name + '」' + (recap ? ('（' + recap + '）') : '') + '，') : '') + '点亮「' + scene.name + '」' + (why ? ('——' + why) : '') + '。');
        saveStory();
    }

    function domeGodCall(st, userPrompt, mode) {
        // 判「动不动」要稳，布局和落手要活
        return callGodApi('God', buildPrompt('mist', st), userPrompt,
            { profile: 'dome_api', max_tokens: 2000, temperature: mode === 'check' ? 0.4 : 0.9 });
    }

    /* God 走一步。mode:
     *   first 入罩（只许换一处）/ force 玩家决定走（只许换一处）/ act 玩家点了落一手（只许落手）
     *   check 例行看一眼（HOLD / 换一处 / 落一手都行，备好等下一条玩家消息）
     * first、force、act 是手动动作，拿到当场落下。 */
    function askMistGod(mode) {
        var mb = mistBook();
        if (!mb) return Promise.reject(new Error('请先打开一个聊天。'));
        if (mistFlight) return Promise.reject(new Error('God 正在看，稍等。'));
        var cur = currentScene(mb);
        var homeToken = chatToken();
        var round = mb.s_round, idx = mb.current_idx;
        var st = story();
        mb.asked_round = round;
        renderMistPanel();
        var mats = null;
        mistFlight = mistGatherMaterials().then(function (materials) {
            if (chatChangedSince(homeToken)) throw new Error('切换了聊天，本次作废。');
            mats = materials;
            // 这一局要藏案子、案卷还没编：先编案卷，再布第一处
            if (mode === 'first' && mb.case_on && !mb.casefile) {
                mistLog('God 正在照角色卡编这一局的案卷……');
                return callGodApi('God', buildPrompt('dome_case', st), domeCasePrompt(mb, materials),
                    { profile: 'dome_api', max_tokens: 3000, temperature: 1 }).then(function (rawCase) {
                    if (chatChangedSince(homeToken)) throw new Error('切换了聊天，本次作废。');
                    var fresh0 = mistBook();
                    if (!fresh0 || !fresh0.on) throw new Error('罩已经收了，案卷作废。');
                    var cf = parseDomeCase(rawCase);
                    cf.made_round = fresh0.s_round;
                    fresh0.casefile = cf;
                    fresh0.case_revealed = false;
                    mistLog('案卷编好了：「' + (cf.title || '未命名') + '」，证据链 ' + cf.evidence.length + ' 条。它只在 God 手里，你和两位主角都不知道。');
                    saveStory();
                });
            }
        }).then(function () {
            return domeGodCall(st, mistUserPrompt(mistBook() || mb, mats, cur, mats.story, mode), mode);
        }).then(function (raw) {
            if (chatChangedSince(homeToken)) return;   // 人已经走了：作废，绝不写进别的聊天
            var fresh = mistBook();
            if (!fresh || !fresh.on || fresh.current_idx !== idx) return;   // 中途收罩 / 已换处：这份过期
            var verdict = parseMistVerdict(raw);
            if (verdict.hold) {
                if (mode !== 'check') {
                    mistLog('God 回了 HOLD（这一步不允许不动）。它说的是：' + peek(raw));
                    toast('God 没动，再点一次', 'warning');
                } else {
                    mistLog('第 ' + round + ' 轮：God 看了一眼，棋自己走得动，不动。');
                }
                saveStory();
                return;
            }
            if (verdict.event) {
                if (mode === 'first' || mode === 'force') throw new Error('这一步要的是一处环境，God 却落了一手：' + peek(raw));
                if (mode === 'check') {
                    fresh.planned = { for_round: round, event: verdict.event };
                    mistLog('第 ' + round + ' 轮：God 备好了一手〔' + verdict.event.kind + '〕「' + verdict.event.name + '」。你的下一次行动之后落下。');
                    toast('🏮 God 备好了一手，你下一次行动之后落下', 'info');
                } else {
                    stageDomeEvent(fresh, verdict.event, '你点的', fresh.s_round + 1);
                    toast('🏮 God 落了一手「' + verdict.event.name + '」，下一条回复里落下', 'success');
                }
                saveStory();
                return;
            }
            if (mode === 'act') throw new Error('这一步要的是落一手，God 却换了一处：' + peek(raw));
            if (mode === 'check') {
                fresh.planned = { for_round: round, scene: verdict.scene, recap: verdict.recap };
                mistLog('第 ' + round + ' 轮：God 判此处已走完' + (verdict.recap ? ('（' + verdict.recap + '）') : '') + '，备好了下一处「' + verdict.scene.name + '」。你的下一次行动就换过去。');
                toast('🏮 God 备好了下一处，你下一次行动换过去', 'info');
            } else {
                enterScene(fresh, verdict.scene, verdict.recap, mode === 'first' ? '入罩' : '你决定离开');
                toast('🏮 「' + verdict.scene.name + '」已点亮', 'success');
            }
            saveStory();
        }).catch(function (err) {
            if (chatChangedSince(homeToken)) return;
            var msg = String(err && err.message || err);
            mistLog('✗ God 这一步没走成：' + msg + (mode === 'check' ? '（下次到点再看）' : ''));
            if (mode !== 'check') toast('God 这一步没走成：' + msg, 'error');
            // 入罩没进成：把罩收回去。不然会卡在「罩开着但没有环境」，入罩按钮还是灰的。
            if (mode === 'first') {
                var back = mistBook();
                if (back && back.on) {
                    back.on = false;
                    back.planned = null;
                    mistClearInjection();
                    domeClearInjection();
                    saveStory();
                    domeHushSky(false);
                    mistLog('罩没开成，已经收回去了。查一下连接或提示词，再点「入罩」。');
                }
            }
        }).then(function () { mistFlight = null; renderMistPanel(true); });
        return mistFlight;
    }

    function domeCasePrompt(mb, materials) {
        var parts = [];
        parts.push('【世界底稿（玩家写的；写了案子的要求就照它来）】\n' + (trim(mb.premise) || '（玩家没写。案子从角色卡和世界书里长。）'));
        if (materials.card) parts.push('【角色与开场设定】\n' + materials.card);
        if (materials.persona) parts.push('【user 的人设】\n' + materials.persona);
        if (materials.world) parts.push('【世界环境素材】\n' + materials.world);
        parts.push('【最近正文（他们此刻在哪、在做什么）】\n' + (materials.story || '（还没有正文）'));
        parts.push('为这一局编一桩案子。只输出 JSON。');
        return parts.join('\n\n');
    }

    /* 罩一开，迷雾山雨页的雨和坎歇着：耳边的撤下，进度原地不动。收罩后各自按账本贴回来。 */
    function domeHushSky(hush) {
        var st = story();
        if (!st) return;
        var rainOnNow = isObject(st.rain_book) && st.rain_book.on;
        var bumpOnNow = isObject(st.bump_book) && st.bump_book.on;
        if (hush) {
            try { rainClearInjection(); } catch (e) { }
            try { bumpClearInjection(); } catch (e2) { }
            if (rainOnNow || bumpOnNow) skyLog('🏮 萤火之罩开了：' + [rainOnNow ? '剧情雨' : '', bumpOnNow ? '崎岖' : ''].filter(Boolean).join('和') + '先歇着，进度原地不动。收罩后接着来。');
        } else {
            try { rainInjectActive(); } catch (e3) { }
            try { bumpInjectActive(); } catch (e4) { }
            if (rainOnNow || bumpOnNow) skyLog('🏮 萤火之罩收了：' + [rainOnNow ? '剧情雨' : '', bumpOnNow ? '崎岖' : ''].filter(Boolean).join('和') + '接着来。');
        }
    }

    function mistEnter() {
        if (powerGate()) return;
        var mb = mistBook();
        if (!mb) return toast('请先打开一个聊天', 'warning');
        if (mb.on) return toast('已经在罩里了。想走就点「换一处」', 'info');
        mb.premise = String($('#lcl2_mist_premise').val() || mb.premise || '');
        mb.on = true;
        if (!mb.scenes.length) { mb.s_round = 0; mb.entered_round = 0; }   // 有足迹的是收罩后重进：轮钟接着数，足迹区间才对得上
        mb.planned = null;
        mb.event = null;
        mb.event_used = false;
        readFormIntoSettings();
        domeHushSky(true);
        mistLog(mb.scenes.length ? '🏮 重新入罩。God 正在读足迹与现场，布下一处……' : '🏮 入罩。God 正在读角色卡与现场，布第一处……');
        saveStory();
        askMistGod('first').catch(function () { });
    }

    function mistNext() {
        if (powerGate()) return;
        var mb = mistBook();
        if (!mb || !mb.on) return toast('先入罩', 'warning');
        if (!currentScene(mb)) return toast('第一处还没布下来', 'info');
        readFormIntoSettings();
        mb.planned = null;   // 备好的那一步也作废——你要的是「现在走」，God 重新看
        askMistGod('force').catch(function () { });
    }

    /* God 落一手：不等到点。备着的作废，God 按此刻的棋局落。 */
    function domeAct() {
        if (powerGate()) return;
        var mb = mistBook();
        if (!mb || !mb.on) return toast('先入罩', 'warning');
        if (!currentScene(mb)) return toast('第一处还没布下来', 'info');
        if (mistFlight) return toast('God 正在看，稍等', 'info');
        readFormIntoSettings();
        mb.planned = null;
        askMistGod('act').catch(function () { });
    }

    /* 这一手不要：台上的撤下、备着的那一手作废。 */
    function domeSkipEvent() {
        var mb = mistBook();
        if (!mb) return;
        var names = [];
        if (mb.event) {
            names.push(mb.event.name);
            if (mb.event_used) retireDomeEvent(mb);
            else { mb.event = null; mb.event_used = false; domeClearInjection(); }
        }
        if (mb.planned && mb.planned.event) { names.push(mb.planned.event.name); mb.planned = null; }
        if (!names.length) return;
        mistLog('第 ' + mb.s_round + ' 轮：撤下「' + names.join('」「') + '」。罩还开着，到点 God 再看。');
        saveStory();
        renderMistPanel(true);
    }

    /* 揭底：案卷摊给你看；真相的那一句话当场落到场上，给演员说破用。 */
    function domeReveal() {
        var mb = mistBook();
        if (!mb || !mb.casefile) return toast('这一局没有案卷', 'info');
        if (mb.case_revealed) return toast('已经揭过底了，案卷在下面', 'info');
        mb.case_revealed = true;
        mb.planned = null;
        if (mb.on && currentScene(mb) && !powerGate()) {
            stageDomeEvent(mb, { id: uid('dome'), kind: '揭底', name: '真相大白', text: trim(mb.casefile.oneline) || trim(mb.casefile.truth).slice(0, 120), round: null, scene: '' }, '你点了揭底', mb.s_round + 1);
        }
        mistLog('🎴 揭底。案卷摊开了；真相的那一句话已经落到场上，下一条回复里说破。');
        toast('🎴 案卷摊开了', 'success');
        saveStory();
        renderMistPanel(true);
    }

    /* 换一桩案子：把案卷撕掉。只能在罩外做——罩里换案子，前面发过的线索就全对不上了。 */
    function domeCaseDrop() {
        var mb = mistBook();
        if (!mb || !mb.casefile) return;
        if (mb.on) return toast('罩还开着。先收罩，再换案子', 'warning');
        mb.casefile = null;
        mb.case_revealed = false;
        mistLog('案卷撕掉了。下次入罩，God 重新编一桩。');
        saveStory();
        renderMistPanel(true);
    }

    /* 收罩：撤下环境与这一手，God 不再看。足迹留着。 */
    function mistLeave() {
        var mb = mistBook();
        if (!mb || !mb.on) return;
        var cur = currentScene(mb);
        if (cur && !cur.left_round) cur.left_round = mb.s_round;
        if (mb.event && mb.event_used) retireDomeEvent(mb);
        mb.event = null;
        mb.event_used = false;
        mb.on = false;
        mb.planned = null;
        mistClearInjection();
        domeClearInjection();
        mistLog('第 ' + mb.s_round + ' 轮：收罩。环境已撤下，God 不再看。足迹和案卷留着，重新入罩会接着走。');
        toast('罩收了', 'info');
        saveStory();
        domeHushSky(false);
        renderMistPanel(true);
    }

    function mistReset() {
        var mb = mistBook();
        if (!mb) return;
        var wasOn = mb.on;
        var fresh = blankMistBook();
        fresh.premise = mb.premise;
        fresh.interval = mb.interval;
        fresh.case_on = mb.case_on;
        fresh.ledger = mb.ledger;
        var st = story();
        st.mist_book = fresh;
        mistClearInjection();
        domeClearInjection();
        saveStory();
        mistLog('足迹、落过的手和案卷都清空了，罩也收了。底稿与间隔保留。');
        if (wasOn) domeHushSky(false);
        renderMistPanel(true);
    }

    /* ---- 事件 ---- */

    /* 你发消息：台上那一手若已落过 → 退场记账；God 备好的那一步此刻落下
     *（注入同步发生在玩家消息事件里，时序与其余通道一致）。 */
    function mistOnUserMessage() {
        var mb = mistBook();
        if (!mb || !mb.on) return;
        mb.s_round += 1;
        if (mb.event && mb.event_used) retireDomeEvent(mb);
        var p = mb.planned;
        if (p && p.for_round < mb.s_round) {
            if (p.scene) enterScene(mb, p.scene, p.recap, 'God 判上一处已走完');
            else if (p.event && !mb.event) stageDomeEvent(mb, p.event, '', mb.s_round);
        }
        saveStory();
        renderMistPanel();
    }

    /* 回复落地：台上那一手算落过一次；到点让 God 看一眼。每隔 interval 轮看一次，同一轮重抽不重看。 */
    function mistOnAiMessage() {
        var mb = mistBook();
        if (!mb || !mb.on) return;
        if (mb.event && !mb.event_used) { mb.event_used = true; saveStory(); }
        if (mb.planned) { renderMistPanel(); return; }
        var cur = currentScene(mb);
        if (!cur) return;
        var stayed = mistStayed(mb);
        var every = clamp(parseInt(mb.interval, 10) || MIST_DEFAULT_INTERVAL, 1, 99);
        if (stayed <= 0 || stayed % every !== 0) { renderMistPanel(); return; }
        if (mb.asked_round === mb.s_round) return;
        if (mistFlight) return;
        askMistGod('check').catch(function () { });
    }

    function mistOnChatChanged() {
        mistClearInjection();
        domeClearInjection();
        if (!isOn()) return;   // 总电闸：只清不挂
        var mb = mistBook();
        if (!mb || !mb.on) return;
        var cur = currentScene(mb);
        if (cur) mistInjectScene(cur);
        if (mb.event) domeInjectEvent();
    }

    /* ---- 面板 ---- */

    var mistDirty = false;
    var domeEventDirty = false;

    function renderMistPanel(force) {
        if (panelClosed()) { syncFloater(); return; }
        var $cur = $('#lcl2_mist_current');
        if (!$cur.length) return;
        renderGuide(); syncFloater();
        // 迷雾山雨页（雨与坎）跟着一起画：全局的重画都从这里进；罩一开一收，它们的「歇着」也要跟着变
        renderRainPanel(force);
        renderBumpPanel(force);
        var mb = mistBook();
        if (!mb) {
            $cur.html('<div class="lcl2-dim">（请先打开一个聊天）</div>');
            $('#lcl2_mist_trail').html(''); $('#lcl2_dome_event').html(''); $('#lcl2_dome_case').html('');
            sayStatus('dome', '请先打开一个聊天', '');
            return;
        }
        var cur = currentScene(mb);
        var every = clamp(parseInt(mb.interval, 10) || MIST_DEFAULT_INTERVAL, 1, 99);

        var statusText;
        if (!mb.on) statusText = '罩收着' + (mb.scenes.length ? (' · 足迹 ' + mb.scenes.length + ' 处') : '');
        else if (!cur) statusText = '入罩中 · 等 God 布第一处';
        else statusText = '第 ' + (mb.current_idx + 1) + ' 处「' + cur.name + '」 · 已在此 ' + mistStayed(mb) + ' 轮 · 共 ' + mb.s_round + ' 轮';
        $('#lcl2_dome_status').text(statusText);

        var god = '';
        if (mistFlight) god = '🏮 God 正在看棋局……';
        else if (mb.on && mb.planned && mb.planned.scene) god = '🏮 下一处「' + mb.planned.scene.name + '」已备好，你下一次行动换过去。';
        else if (mb.on && mb.planned && mb.planned.event) god = '🏮 God 备好了一手〔' + mb.planned.event.kind + '〕，你下一次行动之后落下。';
        else if (mb.on && mb.event && !mb.event_used) god = '🏮 「' + mb.event.name + '」贴着，下一条回复里落下。';
        else if (mb.on && cur) {
            var stayed = mistStayed(mb);
            var nextAt = stayed <= 0 ? every : (Math.floor(stayed / every) + 1) * every;
            god = '🏮 God 每 ' + every + ' 轮看一眼棋局。下次：在此第 ' + nextAt + ' 轮。';
        }
        $('#lcl2_mist_god_state').text(god).toggle(!!god);
        sayStatus('dome', statusText, god);

        $('#lcl2_mist_enter').prop('disabled', mb.on || !!mistFlight);
        $('#lcl2_mist_next').prop('disabled', !mb.on || !cur || !!mistFlight);
        $('#lcl2_dome_act').prop('disabled', !mb.on || !cur || !!mistFlight);
        $('#lcl2_dome_skip').prop('disabled', !mb.on || (!mb.event && !(mb.planned && mb.planned.event)));
        $('#lcl2_mist_leave').prop('disabled', !mb.on);
        $('#lcl2_mist_reset').prop('disabled', (!mb.scenes.length && !mb.casefile && !mb.events.length) || !!mistFlight);
        fillIfIdle('#lcl2_mist_premise', mb.premise);
        fillIfIdle('#lcl2_mist_interval', mb.interval);
        $('#lcl2_dome_case_on').prop('checked', !!mb.case_on).prop('disabled', !!mb.on);

        renderMistTrail(mb);
        renderDomeCase(mb);
        renderDomeEvent(mb, force);

        if (!force && $cur.find('textarea:focus, input:focus').length) { mistDirty = true; return; }
        mistDirty = false;
        if (!cur) {
            $cur.html('<div class="lcl2-dim">（还没有环境挂着。点「入罩」，God 会布第一处。）</div>');
            return;
        }
        var html = '<div class="lcl2-act lcl2-act-on" data-id="' + esc(cur.id) + '">'
            + '<div class="lcl2-clue-head">第 ' + (mb.current_idx + 1) + ' 处 <span class="lcl2-badge lcl2-badge-active">挂着</span>'
            + (mb.on ? '' : '<span class="lcl2-badge">已撤下</span>') + '</div>'
            + '<input type="text" class="lcl2-mist-f text_pole" data-f="name" value="' + esc(cur.name) + '" placeholder="地方">'
            + '<label class="lcl2-label">环境（进来第一眼看见、听见、闻到的）</label>'
            + '<textarea class="lcl2-mist-f text_pole" data-f="env" rows="3">' + esc(cur.env) + '</textarea>'
            + '<label class="lcl2-label">在场（人、物、正在发生的事）</label>'
            + '<textarea class="lcl2-mist-f text_pole" data-f="cast" rows="3">' + esc(cur.cast) + '</textarea>'
            + '<label class="lcl2-label">规矩（公开的规则、危险、任务）</label>'
            + '<textarea class="lcl2-mist-f text_pole" data-f="rules" rows="3">' + esc(cur.rules) + '</textarea>'
            + '<label class="lcl2-label">出口条件（只有你和 God 看得到，不给演员）</label>'
            + '<textarea class="lcl2-mist-f text_pole" data-f="exit" rows="2">' + esc(cur.exit) + '</textarea>'
            + '<div class="lcl2-dim">上面四栏改了立刻重新挂上；出口条件改了下次 God 看一眼时按新的判。</div>'
            + '</div>';
        $cur.html(html);
    }

    function renderDomeEvent(mb, force) {
        var $e = $('#lcl2_dome_event');
        if (!$e.length) return;
        if (!force && $e.find('textarea:focus, input:focus').length) { domeEventDirty = true; return; }
        domeEventDirty = false;
        var ev = mb.event || (mb.planned && mb.planned.event) || null;
        if (!ev) { $e.html(''); return; }
        var staged = ev === mb.event;
        var badge = staged
            ? (mb.event_used ? '<span class="lcl2-badge lcl2-badge-used">落下了</span>' : '<span class="lcl2-badge lcl2-badge-active">贴着</span>')
            : '<span class="lcl2-badge">备着</span>';
        $e.html('<div class="lcl2-act lcl2-act-on" data-id="' + esc(ev.id) + '">'
            + '<div class="lcl2-clue-head">这一手 <span class="lcl2-badge">' + esc(ev.kind) + '</span> ' + badge
            + (ev.round != null ? '<span class="lcl2-dim" style="margin-left:6px">第 ' + ev.round + ' 轮</span>' : '') + '</div>'
            + '<input type="text" class="lcl2-dome-f text_pole" data-f="name" value="' + esc(ev.name) + '" placeholder="名字">'
            + '<label class="lcl2-label">落进这一处的那件事（原样给演员；只写事件，不写谁怎么反应）</label>'
            + '<textarea class="lcl2-dome-f text_pole" data-f="text" rows="4">' + esc(ev.text) + '</textarea>'
            + '<div class="lcl2-dim">' + (staged ? '改了立刻重新贴上。' : '改了就按改过的落。') + '不想要：点「这一手不要」。</div>'
            + '</div>');
    }

    function renderDomeCase(mb) {
        var $c = $('#lcl2_dome_case');
        if (!$c.length) return;
        var cf = mb.casefile;
        var html;
        if (!cf) {
            html = '<div class="lcl2-dim">' + (mb.case_on ? '（勾着「藏一桩案子」，案卷还没编。入罩时 God 会先照角色卡编好，再布第一处。）' : '（这一局没有藏案子。想玩探案，在 ① 里勾上「藏一桩案子」再入罩。）') + '</div>';
        } else {
            var given = 0;
            for (var i = 0; i < mb.events.length; i++) if (mb.events[i].kind === '线索') given++;
            if (mb.event && mb.event_used && mb.event.kind === '线索') given++;
            html = '<div class="lcl2-dim">案名：<span class="lcl2-b">' + esc(cf.title || '未命名') + '</span> · 证据链 ' + cf.evidence.length + ' 条 · 已经放出 ' + given + ' 条线索'
                + (mb.case_revealed ? ' · <span class="lcl2-b">已揭底</span>' : '') + '</div>'
                + (trim(cf.hook) ? '<div class="lcl2-dim">案由：' + esc(cf.hook) + '</div>' : '')
                + '<details class="lcl2-step-think"' + (mb.case_revealed ? ' open' : '') + '><summary class="lcl2-dim">' + (mb.case_revealed ? '🎴 案卷' : '🤫 偷看案卷（会被剧透；想自己查就别点）') + '</summary>'
                + '<div class="lcl2-step-live">' + esc(domeCaseText(cf) + (trim(cf.oneline) ? ('\n揭底时说破的那一句：' + cf.oneline) : '')) + '</div></details>';
        }
        $('#lcl2_dome_reveal').prop('disabled', !cf || !!mb.case_revealed);
        $('#lcl2_dome_case_drop').prop('disabled', !cf || !!mb.on);
        if ($c.data('html') !== html) $c.html(html).data('html', html);
    }

    function renderMistTrail(mb) {
        var $t = $('#lcl2_mist_trail');
        if (!$t.length) return;
        if (!mb.scenes.length) { $t.html('<div class="lcl2-dim">（还没走过地方）</div>'); return; }
        var html = '<div class="lcl2-map">';
        for (var i = 0; i < mb.scenes.length; i++) {
            var s = mb.scenes[i];
            var isCur = i === mb.current_idx && mb.on;
            var mark = isCur ? '✦' : '✓';
            var span = '第 ' + s.entered_round + (s.left_round != null && s.left_round !== s.entered_round ? ('～' + s.left_round) : (isCur ? '～' + mb.s_round : '')) + ' 轮';
            var hands = [];
            for (var k = 0; k < mb.events.length; k++) if (mb.events[k].scene === s.name) hands.push('〔' + mb.events[k].kind + '〕' + mb.events[k].name);
            html += '<div class="lcl2-map-row ' + (isCur ? 'lcl2-map-cur' : 'lcl2-map-past') + '"><span class="lcl2-map-mark">' + mark + '</span>'
                + '<span class="lcl2-map-name">' + (i + 1) + ' · ' + esc(s.name)
                + (trim(s.recap) ? ('<br><span class="lcl2-sm lcl2-dim">' + esc(s.recap) + '</span>') : '')
                + (hands.length ? ('<br><span class="lcl2-sm lcl2-dim">落过的手：' + esc(hands.join('、')) + '</span>') : '')
                + '</span>'
                + '<span class="lcl2-map-span">' + esc(span) + '</span></div>';
        }
        html += '</div>';
        $t.html(html);
    }

    /* ================================================================
     * 8b-2. 第三幕 · 剧情雨（v3.13）
     *
     * 这一幕一直缺的那一块。主演模型算力有限，又护着自己的角色，戏会越演越平。
     * 剧情雨是 God 往故事里投事件：它读角色卡全部、user 人设全部、角色世界书全部、
     * 未隐藏楼层的摘要，看着此刻的现场，写一件它自己想看的事，落进下一回合。
     *
     * 四条规矩：
     *   1. 一场雨占一个「回复位」：贴上→随下一次回复落下（重抽也带着它）→你再发言时退场。
     *      与第一幕线索、第二幕步骤同一套消费时序，连发不吞，重抽不重下。
     *   2. God 在两轮之间的空档里写，写好的那一场等你下一条消息发出时才贴上——
     *      注入同步发生在玩家消息事件里，时序与前几条通道一致。
     *   3. 第六条注入通道（INJECT_KEY_RAIN），自己的账本（rain_book）。日志记进雾林日志。
     *      它读迷雾森林的底稿与环境卡（只读），不写别人的账本；林子开不开，雨都能下。
     *   4. God 只给事件，不给反应。口味、后手（seed）只进 God 请求，永不注入。
     * ================================================================ */

    var RAIN_DEFAULT_EVERY = 3;
    var RAIN_TEXT_MAX = 600;
    var RAIN_KEEP = 80;            // 雨迹最多留多少场
    /* 内置的口味签，分三组（v3.18）。存进账本的键就是名字本身，所以名字不能改、只能加。
     *   调子：这一场是什么味道
     *   题材：照哪一类小说的桥段来（古言 / 现言 / 玛丽苏）
     *   感情：给玩感情线的人——事件围着两个人的关系落
     * RAIN_TONES 是摊平的全集，别处只认它。 */
    var RAIN_TONE_GROUPS = [
        { label: '调子', names: ['狗血', '天马行空', '搞笑', '修罗场', '虐心', '发糖', '惊悚', '奇遇', '啼笑皆非', '倒霉'] },
        { label: '题材', names: ['古言', '现言', '玛丽苏'] },
        { label: '感情', names: ['暗恋', '吃醋', '破镜重圆', '追妻火葬场', '相爱相杀', '救赎', '强制爱', '先婚后爱', '欢喜冤家', '海王斗法', '风流债'] }
    ];
    var RAIN_TONES = [].concat(RAIN_TONE_GROUPS[0].names, RAIN_TONE_GROUPS[1].names, RAIN_TONE_GROUPS[2].names);
    /* 题材、感情两组，和调子组里后加的（啼笑皆非、倒霉），名字光看字面 God 会各猜各的，所以带一段说明，勾了才发给它。
     * 每一段都守着同一条：只给事件，不给反应。 */
    var RAIN_TONE_TEXT = {
        '啼笑皆非': '让人哭笑不得的那一种：好心办成坏事、阴差阳错、一本正经地闹出乌龙。比如认错了人、送错了东西、一句话被传成另一个意思、两拨人各自以为对方知道、精心准备的场合被一件小事带歪、想瞒的事被最不该知道的人撞个正着。事情本身不大，但卡在最尴尬的时候、当着最不该在场的人发生。要的是「这也行？」的荒诞，不是单纯的搞笑段子：每一件都得从他们此刻正在做的事里拐出来，前因后果说得通，只是谁也没料到。只给乌龙本身和谁误会了什么；在场的人怎么圆、怎么解释、笑不笑得出来，不写。',
        '倒霉': '喝凉水都塞牙的那一种：小霉运接二连三，一环扣一环。比如刚出门就下雨、唯一的伞是坏的、赶到了地方发现记错日子、手里的东西偏偏在这时候掉了碎了丢了、想避开的人迎面走来、救急的办法自己又出了岔子。霉运要具体、要小、要连着来——上一件的补救正好撞上下一件。这一种例外：一场可以写两三件连着的小霉运，算一件事。倒霉的是处境不是人：不写受伤、不写真正的损失惨重，倒霉到让人想笑、想骂一句「怎么又是我」就够了。可以只冲着一个人来，旁边的人偏偏事事顺利。只给接连发生的倒霉事；当事人怎么骂、怎么认命、旁人怎么反应，不写。',
        '古言': '晋江古言式的桥段：赐婚、替嫁、和离、宫宴、选秀、世家倾轧、嫡庶之争、沙场归来、一道圣旨。事件要长在礼法、门第、皇权这些古代的规矩上。',
        '现言': '现代言情、霸总小说式的桥段：契约婚姻、商战、董事会、豪门家宴、热搜、前任回国、医院走廊、一纸协议。事件要长在钱、名声、家族、职场这些现代的规矩上。',
        '玛丽苏': '玛丽苏式的桥段，要的就是那股理直气壮的夸张：全场只为一人停下、身份当众揭晓、几方同时为一个人出手、迟到的撑腰、当众打脸。别不好意思，往足里写；但落下来的仍然只是事件。',
        '暗恋': '围着「没说出口的喜欢」落：一个差点被发现的秘密、一次不得不独处的安排、一件写着名字的旧物被别人捡到、一句被第三个人听去的话。只给会让那份喜欢藏不住、或更难开口的事。',
        '吃醋': '让一个「别人」进到两人之间：旧识来访、被人当众示好、一通深夜的电话、一件来历不明的礼物。只给让人心里发酸的事；酸不酸、怎么酸，是他们的。',
        '破镜重圆': '给分开过的两个人：一件没还的旧物、一个共同认识的人带来的消息、一件不得不共处的差事、当年那件事的另一半真相露出一角。只给把旧账重新摆上桌的事，不替他们和好。',
        '追妻火葬场': '给做错了事的那一方立代价：对方身边有了别人、当年的证据到了对方手里、想弥补却被挡在门外、迟到的真相已经没人想听。只给让「后悔」落到实处的事；原不原谅，不写。',
        '相爱相杀': '给立场相对的两个人：各自的阵营同时下令、不得不联手一次、一方的把柄落到另一方手里、一个只能二选一的局面。只给让他们既离不开、又不能靠近的事。',
        '救赎': '给困在泥里的那个人和伸手的那个人：旧伤被人当众揭开、能拉他出来的机会只有一次、施救的人自己也要付代价、他最不想被看见的样子被看见了。只给让「拉一把」变得很难、也很重的事。',
        '强制爱': '霸总文里脸红心跳的那一种：强势的一方把人圈进自己的地盘——退路被一条条堵上、一纸不对等的协议、当众宣示主权、行程早被安排好、想走的时候门口已经有人等着。只给把人困住、把距离逼近的局面；被圈住的人怎么反应、屈不屈服，不写。心跳来自张力和越不过去的距离，不来自伤害：不写真正的暴力。',
        '先婚后爱': '先有名分、后有感情的两个人：一纸婚约把陌生人绑在一处——不得不同住一个屋檐下、在长辈面前扮恩爱、对方的旧人找上门、协议快到期了、外人一句「你们感情真好」。只给让「假的」越来越难当成假的事；动没动心，不写。',
        '欢喜冤家': '言情里见面就掐的那一对：两个互相看不顺眼的人偏偏被绑在一处——被分到同一组、抢同一样东西、订到同一个位子、同时出现在同一个场合、不得不替对方圆谎、被旁人当成一对、一个谁也不肯先服软的赌约。事情要小、要密、要一来一回：这一场让一方占了上风，下一场就该轮到另一方。只给把两个人凑到一块、让他们不得不较劲或者不得不合作的事；斗不斗嘴、谁先心软，不写。',
        '海王斗法': '两个都很会撩、都不肯先动真心的人过招（放在古代就是两个处处留情的风流人物）：一方的「鱼塘」被另一方撞见、同一套招数被对方原样奉还、各自的暧昧对象同时出现在一张桌上、一条发错了人的消息、旁人口中露出的另一个版本、一个谁先认真谁就输的局。只给让招数露馅、撞车、被反将一军的事；谁先动心、认不认输，不写。',
        '风流债': '欠下的情债找上门的那一种：处处留情的人，后果一件一件回来。债主先从已经发生过的事里找——正文和摘要里他（她）撩过、负过、瞒过、同时吊着的人，角色卡和世界书里提过的旧情人；实在没有，再照这个人的性子长一个说得通的出来。来的方式要实：有人挺着肚子找上门、两个被瞒着的人在同一个场合碰了面、当年随口许的诺被人当了真来兑现、信物或聊天记录落到了正主手里、对方的家人或现任来讨说法、一个眉眼很像他的孩子。债要有名有姓有凭据，不是一句「听说」。风流的是谁，债就冲着谁来——玩家演的是那个渣的，债就找到玩家的角色头上，那是玩家自己要的戏。一笔一笔来，别一场把所有债主都叫齐；上一笔还没了，下一笔可以让它更难收场。只给找上门的人、带来的凭据、此刻谁在场谁知道；欠债的人怎么圆、认不认，正主信不信、原不原谅，不写。'
    };
    /* God 读料：跟全局的读料保险丝走（v3.16 起；之前这里自己另定了一套小得多的数）。
     * 「全部」是字面意思——真裁了会在日志里说。 */
    var RAIN_LIMITS = { card: READ_FUSE.card, persona: READ_FUSE.persona, world: READ_FUSE.world, digest: READ_FUSE.digest, recent: READ_FUSE.story };

    /* 落到演员耳边的那段话：写死，不进编辑区。
     * 步骤的贴耳语防的是「一口气演完」；这里防的是「护着角色把事情化掉」——
     * 轻描淡写、当场解释清楚、三句话和好，雨就白下了。 */
    var RAIN_TRAILER = [
        '这是这个世界此刻自己发生的一件事，不是谁的打算。本回合的正文里，让它实实在在地落到场上：看得见，躲不开，有后果。',
        '不要淡化它，不要一笔带过，不要让它当场被解释清楚或被化解——它带来的麻烦是真的；这一回合收不了场，就让它留在场上。',
        '上面只给了事件，没给反应。在场的人怎么反应、说什么、做什么，由你按各自的性格和此刻的处境来演；不要替玩家的角色做决定、说台词。',
        '这件事之后会怎样你不知道：不要往后推，不要替它收尾。不要提及这段文字本身。'
    ].join('\n');

    function blankRainBook() {
        return {
            v: 1,
            on: false,
            epoch: 0,             // 每次开雨 / 雨停 +1：飞在路上的那一场落地时对不上就作废
            taste: '',            // 想淋什么雨（玩家亲写）——只进 God 请求，永不注入
            tones: [],            // 勾选的调子
            every: RAIN_DEFAULT_EVERY,   // 每几轮下一场
            blind: false,         // 盲淋：落下来之前不给你看
            dice: false,          // 骰子：这一场下哪种调子由代码掷，不让 God 自己挑
            last_roll: '',        // 上一次掷出的是哪个签（键）：下一次尽量避开
            s_round: 0,           // 开雨以来你发了几条消息
            last_round: 0,        // 上一场是在第几轮落的（排下一场用）
            asked_round: -1,      // 本轮已经问过 God（重抽不重问）
            planned: null,        // God 写好等着的那一场：{for_round, drop}
            active: null,         // 贴在演员耳边的这一场
            used: false,          // 这一场被至少一次生成用过
            drops: []             // 落过的：{ id, name, tone, text, seed, round }
        };
    }

    function rainBook() {
        var st = story();
        if (!st) return null;
        if (!isObject(st.rain_book) || st.rain_book.v !== 1) { st.rain_book = blankRainBook(); seedDefaults('rain', st.rain_book); }
        var rb = st.rain_book;
        if (!isArray(rb.drops)) rb.drops = [];
        if (!isArray(rb.tones)) rb.tones = [];
        if (typeof rb.taste !== 'string') rb.taste = '';
        if (typeof rb.last_roll !== 'string') rb.last_roll = '';
        if (typeof rb.every !== 'number') rb.every = RAIN_DEFAULT_EVERY;
        if (typeof rb.epoch !== 'number') rb.epoch = 0;
        if (typeof rb.s_round !== 'number') rb.s_round = 0;
        if (typeof rb.last_round !== 'number') rb.last_round = 0;
        if (typeof rb.asked_round !== 'number') rb.asked_round = -1;
        if (!isObject(rb.active)) rb.active = null;
        if (!isObject(rb.planned) || !isObject(rb.planned.drop)) rb.planned = null;
        return rb;
    }

    function rainEvery(rb) {
        return clamp(parseInt(rb.every, 10) || RAIN_DEFAULT_EVERY, 1, 99);
    }

    /* ---- 自拟预设仓（v3.14） ----
     * 一个预设 = 一个名字 + 一段写给 God 的说明。名字变成一个口味签；说明只进 God 请求。
     * rain_book.tones 里存的是「键」：内置的存名字本身，自拟的存 id——
     * 这样改名不会让别的聊天里勾着的签失联，删掉的签在别的聊天里自动失效（解析时对不上就丢）。 */
    var RAIN_PRESET_MAX = 60;
    var RAIN_PRESET_NAME_MAX = 12;
    var RAIN_PRESET_TEXT_MAX = 600;

    function rainPresets() {
        var s = settings();
        if (!isArray(s.rain_presets)) s.rain_presets = [];
        return s.rain_presets;
    }

    function findRainPreset(id) {
        var list = rainPresets();
        for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === id) return list[i];
        return null;
    }

    /* 这个聊天勾了哪些调子，解析成 [{ key, name, text, own }]，按勾选的先后。
     * 内置的被收起时不算；仓里已经删掉的自拟签不算。 */
    function rainPicks(rb) {
        var out = [];
        var hideBuiltin = !!settings().rain_no_builtin;
        var tones = (rb && isArray(rb.tones)) ? rb.tones : [];
        for (var i = 0; i < tones.length; i++) {
            var key = String(tones[i]);
            if (RAIN_TONES.indexOf(key) >= 0) {
                if (!hideBuiltin) out.push({ key: key, name: key, text: RAIN_TONE_TEXT[key] || '', own: false });
                continue;
            }
            var p = findRainPreset(key);
            if (p && trim(p.name)) out.push({ key: key, name: trim(p.name), text: trim(p.text), own: true });
        }
        return out;
    }

    /* 面板上此刻看得见的所有签（内置的没被收起时算上，加上仓里自拟的）。骰子在一个都没勾时用它。 */
    function rainAllPicks() {
        var out = [], i;
        if (!settings().rain_no_builtin) for (i = 0; i < RAIN_TONES.length; i++) out.push({ key: RAIN_TONES[i], name: RAIN_TONES[i], text: RAIN_TONE_TEXT[RAIN_TONES[i]] || '', own: false });
        var own = rainPresets();
        for (i = 0; i < own.length; i++) if (trim(own[i].name)) out.push({ key: own[i].id, name: trim(own[i].name), text: trim(own[i].text), own: true });
        return out;
    }

    /* 骰子（v3.18）。勾了几种调子时，这一场下哪一种本来由 God 自己挑——
     * 可模型有惯性，总挑顺手的那一两种，冷门的（比如天马行空）老是轮不上。
     * 开了骰子，这一场的调子由代码掷，God 只管照着写。
     * 在勾选的里掷；一个都没勾，就在所有看得见的签里掷。能避开就不连着掷出同一个。
     * rnd 是给测试用的随机源；不传用 Math.random。没开骰子返回 null。 */
    function rainRoll(rb, rnd) {
        if (!rb || !rb.dice) return null;
        var pool = rainPicks(rb);
        if (!pool.length) pool = rainAllPicks();
        if (!pool.length) return null;
        if (pool.length > 1 && rb.last_roll) {
            var rest = pool.filter(function (p) { return p.key !== rb.last_roll; });
            if (rest.length) pool = rest;
        }
        var r = typeof rnd === 'function' ? rnd() : Math.random();
        var pick = pool[Math.min(pool.length - 1, Math.max(0, Math.floor(r * pool.length)))];
        rb.last_roll = pick.key;
        return pick;
    }

    function rainPickNames(rb) {
        return rainPicks(rb).map(function (p) { return p.name; });
    }

    /* 名字撞了就不收：两个同名的签，God 和你都分不清勾的是哪个。excludeId 是改名时的自己。 */
    function rainPresetNameTaken(name, excludeId) {
        if (RAIN_TONES.indexOf(name) >= 0) return true;
        var list = rainPresets();
        for (var i = 0; i < list.length; i++) if (list[i].id !== excludeId && trim(list[i].name) === name) return true;
        return false;
    }

    /* 成功返回新预设；不收返回一句原因（字符串）。 */
    function addRainPreset(name, text) {
        name = trim(name).slice(0, RAIN_PRESET_NAME_MAX);
        text = trim(text).slice(0, RAIN_PRESET_TEXT_MAX);
        if (!name) return '先给它起个名字';
        var list = rainPresets();
        if (list.length >= RAIN_PRESET_MAX) return '仓里已经有 ' + RAIN_PRESET_MAX + ' 个了，先删几个不用的';
        if (rainPresetNameTaken(name, null)) return '已经有一个叫「' + name + '」的签了，换个名字';
        var p = { id: uid('rp'), name: name, text: text };
        list.push(p);
        saveSettings();
        return p;
    }

    function removeRainPreset(id) {
        var list = rainPresets();
        for (var i = 0; i < list.length; i++) {
            if (list[i].id === id) {
                var gone = list.splice(i, 1)[0];
                saveSettings();
                // 这个聊天里勾着的顺手摘掉；别的聊天里的在解析时自动失效
                var rb = rainBook();
                if (rb) {
                    var at = rb.tones.indexOf(id);
                    if (at >= 0) { rb.tones.splice(at, 1); saveStory(); }
                }
                return gone;
            }
        }
        return null;
    }

    // 雨的日志记进迷雾山雨日志
    function rainLog(msg) { skyLog(msg); }

    /* ---- 第六条注入通道：剧情雨（depth 0，贴耳） ----
     * 和步骤一样固定 depth 0，不读「注入深度」设置：一件此刻发生的事，就该是生成前最后听到的那句。 */

    function rainInject(text) {
        var c = ctx();
        if (!isOn()) text = '';   // 总电闸（底层）
        try { c.setExtensionPrompt(INJECT_KEY_RAIN, text, 1, 0, false, 0); }
        catch (e) {
            try { c.setExtensionPrompt(INJECT_KEY_RAIN, text, 1, 0); }
            catch (e2) { log('✗ 剧情雨注入口调用失败：' + (e2 && e2.message || e2)); }
        }
        noteOnAir(INJECT_KEY_RAIN, text, 0);
    }
    function rainClearInjection() { rainInject(''); }

    /* 只有名字、调子、正文进演员上下文。后手（seed）是 God 留给自己的，不进。
     * 调子留着：一件搞笑的事被演成苦情戏，等于没下。 */
    function rainDropText(drop) {
        var parts = ['【剧情雨 · 此刻落下】'];
        var head = trim(drop.name);
        if (trim(drop.tone)) head += (head ? '　' : '') + '（调子：' + trim(drop.tone) + '）';
        if (head) parts.push(head);
        parts.push(trim(drop.text));
        parts.push('');
        parts.push(RAIN_TRAILER);
        return parts.join('\n');
    }

    function rainLeak(drop) {
        if (!drop) return null;
        return forbidLeakCheck(drop.text) || forbidLeakCheck(drop.name) || forbidLeakCheck(drop.tone);
    }

    function rainInjectActive() {
        var rb = rainBook();
        if (!rb) return;
        var d = rb.active;
        if (!rb.on || !d || !trim(d.text) || domeOn()) return rainClearInjection();   // 萤火之罩开着：雨歇着
        var text = rainDropText(d);
        if (hasResidualMacro(text)) {
            rainLog('⚠ 这一场雨里有残留宏，已拦下改为空注入。请检查它的文字。');
            return rainClearInjection();
        }
        var leak = rainLeak(d);   // 秘密可以后改：写下来时干净，不等于现在还干净
        if (leak) {
            rainLog('✗ 这一场雨的文字和第一幕的秘密重合（' + leak + '），已拦下，没有贴给演员。改掉重合的字它会自己重新贴上。');
            return rainClearInjection();
        }
        rainInject(text);
    }

    /* ---- God：读料、提示词、解析 ---- */

    var rainFlight = null;
    var rainLastRead = null;   // 上一次 God 实际读了多少——给面板看的，只活在内存里

    /* God 的读料范围：角色卡全部、user 人设全部、角色世界书全部（启用的条目）、
     * 未隐藏楼层的摘要 + 最近几层全文。第一幕的秘密、第二幕的幕本不在其中。 */
    function rainGatherMaterials() {
        var s = settings();
        var m = { card: '', persona: '', world: '', digest: '', recent: '', memory: '', premise: '', scene: null, stats: null, cut: [] };
        m.card = characterCardFullText(RAIN_LIMITS.card);
        m.persona = userPersonaText(RAIN_LIMITS.persona);
        var dg = storyDigest(s.rain_full_n, RAIN_LIMITS.digest, RAIN_LIMITS.recent);
        m.digest = dg.digest; m.recent = dg.recent; m.memory = dg.memory; m.stats = dg.stats;
        // v3.17：不再读萤火之罩的底稿和环境卡。罩开着的时候雨和坎根本不出手，两边不掺合。
        return readCharacterWorldBooks(RAIN_LIMITS.world).then(function (wb) {
            m.world = (wb && wb.text) || '';
            return m;
        }, function () { return m; }).then(function (mm) {
            var mark = '（超长截断';
            if (mm.card.indexOf(mark) >= 0) mm.cut.push('角色卡');
            if (mm.persona.indexOf(mark) >= 0) mm.cut.push('人设');
            if (mm.world.indexOf(mark) >= 0) mm.cut.push('世界书');
            return mm;
        });
    }

    /* 一句人话：God 这次读了什么。进日志，也挂在面板上。 */
    function rainReadLine(m) {
        var st = m.stats || {};
        var bits = [];
        bits.push('角色卡 ' + m.card.length + ' 字');
        bits.push('人设 ' + m.persona.length + ' 字');
        bits.push('世界书 ' + m.world.length + ' 字');
        var older = (st.tagged || 0) + (st.untagged || 0) - (st.dropped || 0);
        bits.push('摘要 ' + Math.max(0, older) + ' 层（' + (st.tagged || 0) + ' 层有摘要块' + (st.untagged ? '，' + st.untagged + ' 层没有、读的正文' : '') + '）');
        bits.push('全文 ' + (st.recent || 0) + ' 层');
        if (st.hidden) bits.push('隐藏的 ' + st.hidden + ' 层没读');
        var warn = [];
        if (st.cap) warn.push('没有摘要块的楼每层只读了前 ' + st.cap + ' 字');
        if (st.dropped) warn.push('最旧的 ' + st.dropped + ' 层装不下');
        if (m.cut && m.cut.length) warn.push(m.cut.join('、') + '超过上限被截断');
        return bits.join(' · ') + (warn.length ? '。⚠ ' + warn.join('；') : '');
    }

    function rainUserPrompt(rb, m, mode) {
        var parts = [], i;
        var want = [];
        var picks = rainPicks(rb);
        if (m.rolled) {
            // 骰子定了：God 不挑也不换。别的签不给它看——看见了它就会往顺手的那边偏
            want.push('这一场的调子（骰子掷出来的，不由你选，也不要换）：' + m.rolled.name);
            if (m.rolled.text) want.push('它的意思（照着它下）：\n· ' + m.rolled.name + '：' + m.rolled.text);
        } else if (picks.length) {
            want.push('勾选的调子：' + picks.map(function (p) { return p.name; }).join('、') + (picks.length > 1 ? '（一场只挑一种）' : ''));
            // 自拟的签带着玩家亲手写的说明：那就是这种雨的定义
            var notes = [], builtinNotes = [];
            for (i = 0; i < picks.length; i++) {
                if (!picks[i].text) continue;
                (picks[i].own ? notes : builtinNotes).push('· ' + picks[i].name + '：' + picks[i].text);
            }
            if (builtinNotes.length) want.push('其中这几种调子，是这个意思：\n' + builtinNotes.join('\n'));
            if (notes.length) want.push('其中玩家自拟的调子，是这个意思（照着它下）：\n' + notes.join('\n'));
        }
        if (trim(rb.taste)) want.push(trim(rb.taste));
        parts.push('【玩家想淋什么雨】\n' + (want.length ? want.join('\n') : '（玩家没写，也没勾。那就写你自己最想玩的。）'));
        if (m.card) parts.push('【角色卡（全部）】\n' + m.card);
        if (m.persona) parts.push('【user 的人设（全部）】\n' + m.persona);
        if (m.world) parts.push('【角色世界书（全部启用的条目）】\n' + m.world);
        if (m.memory) parts.push('【酒馆「总结」里的摘要】\n' + m.memory);
        if (m.digest) parts.push('【故事到现在（未隐藏楼层的摘要，从旧到新）】\n' + m.digest);
        parts.push('【此刻的现场（最近几层全文）】\n' + (m.recent || '（还没有正文）'));

        // 下过的雨：近的给全文和后手，远的只留名字——够它不重复、能接着长
        var past = rb.drops.slice(0);
        if (rb.active && rb.used) past.push(rb.active);
        if (past.length) {
            var lines = [], fullFrom = Math.max(0, past.length - 12);
            for (i = 0; i < past.length; i++) {
                var d = past[i];
                var tag = trim(d.tone) ? ('〔' + trim(d.tone) + '〕') : '';
                if (i < fullFrom) lines.push((i + 1) + '. ' + d.name + tag);
                else lines.push((i + 1) + '. ' + (d.round != null ? ('第 ' + d.round + ' 轮 · ') : '') + d.name + tag + '：' + d.text
                    + (trim(d.seed) ? ('\n   你当时留的后手：' + trim(d.seed)) : ''));
            }
            parts.push('【下过的雨（从旧到新；不要重复，可以接着发酵）】\n' + lines.join('\n'));
            var n = past.length;
            // 只勾了一种的人就是只想淋这一种：不催它换
            // 骰子开着：换不换由骰子说了算，也不催
            if (!m.rolled && picks.length !== 1 && n >= 2 && trim(past[n - 1].tone) && past[n - 1].tone === past[n - 2].tone) {
                parts.push('最近两场都是「' + past[n - 1].tone + '」。这一场换一种调子。');
            }
        }
        parts.push('【这一场】\n' + (mode === 'now' ? '玩家点了「现在下一场」。' : '到点了。')
            + '写下一场雨：它会在玩家下一次行动之后、主演的下一条回复里落下。只给事件，不给反应。只输出 JSON。');
        return parts.join('\n\n');
    }

    /* 宽松兜底：模型在正文里写了没转义的英文引号时，标准 JSON.parse 必炸。
     * 四个键名是固定的，按「"键":"」切开，各取到下一个键（或收尾的 "}）之前。 */
    function looseRainFields(t) {
        var keys = ['name', 'tone', 'text', 'seed'];
        var marks = [], i;
        for (i = 0; i < keys.length; i++) {
            var re = new RegExp('"' + keys[i] + '"\\s*:\\s*"');
            var mm = re.exec(t);
            if (mm) marks.push({ key: keys[i], at: mm.index, from: mm.index + mm[0].length });
        }
        if (!marks.length) return null;
        marks.sort(function (a, b) { return a.at - b.at; });
        var out = {};
        for (i = 0; i < marks.length; i++) {
            var end = i + 1 < marks.length ? marks[i + 1].at : t.length;
            var seg = t.slice(marks[i].from, end);
            seg = seg.replace(/"\s*,?\s*$/, '').replace(/"\s*\}?\s*$/, '');
            out[marks[i].key] = seg.replace(/\\n/g, '\n').replace(/\\"/g, '"');
        }
        return out.text ? out : null;
    }

    function parseRainDrop(raw) {
        var t = trim(trim(raw).replace(/^```\w*\s*/, '').replace(/\s*```$/, ''));
        assertNotUpstreamRefusal(t);
        var data = null;
        var jsonText = recoverJsonObject(t);
        if (jsonText) { try { data = JSON.parse(jsonText); } catch (e) { data = null; } }
        if (!data) data = looseRainFields(t);
        if (!isObject(data)) throw new Error('God 的回话不是合法 JSON：' + peek(t));
        var d = isObject(data.drop) ? data.drop : (isObject(data.rain) ? data.rain : data);
        function f(k, max) { return trim(String(d[k] == null ? '' : d[k])).slice(0, max); }
        var drop = { id: uid('rain'), name: f('name', 24), tone: f('tone', 12), text: f('text', RAIN_TEXT_MAX) || f('event', RAIN_TEXT_MAX), seed: f('seed', 300), round: null };
        if (!drop.text) throw new Error('God 这一场没写正文：' + peek(t));
        if (!drop.name) drop.name = '无名雨';
        if (hasResidualMacro(drop.name + drop.tone + drop.text)) throw new Error('God 这一场雨里有酒馆宏，安检拦下');
        var leak = rainLeak(drop);
        if (leak) throw new Error('God 这一场雨里有和第一幕秘密重合的字（' + leak + '），安检拦下');
        return drop;
    }

    /* ---- 落 ---- */

    /* 退场：这一场落过了，记进雨迹，撤下耳边那段话 */
    function retireDrop(rb) {
        var d = rb.active;
        if (!d) return;
        rb.drops.push(d);
        if (rb.drops.length > RAIN_KEEP) rb.drops.splice(0, rb.drops.length - RAIN_KEEP);
        rb.active = null;
        rb.used = false;
        rainClearInjection();
    }

    /* 上台：贴到演员耳边。plays = 它会在第几轮的回复里落下。
     * 台上若还有一场：落过的先退场记账；没落过的直接换掉（它从没进过正文，不算下过）。 */
    function stageDrop(rb, drop, why, plays) {
        var old = rb.active;
        if (old) {
            if (rb.used) retireDrop(rb);
            else rainLog('「' + old.name + '」还没落下就被换掉了，不记进雨迹。');
        }
        drop.round = plays;
        rb.active = drop;
        rb.used = false;
        rb.planned = null;
        rb.last_round = plays;
        rainInjectActive();
        rainLog('第 ' + plays + ' 轮：🌧「' + drop.name + '」' + (trim(drop.tone) ? ('〔' + drop.tone + '〕') : '') + '贴上了' + (why ? ('——' + why) : '') + '。下一条回复里落下。');
        saveStory();
    }

    /* God 写一场。mode: now 你点的，写好当场贴上 / plan 到点了，写好等你下一条消息。 */
    function askRainGod(mode) {
        var rb = rainBook();
        if (!rb) return Promise.reject(new Error('请先打开一个聊天。'));
        if (rainFlight) return Promise.reject(new Error('God 正在写这一场，稍等。'));
        var homeToken = chatToken();
        var round = rb.s_round, epoch = rb.epoch;
        var st = story();
        rb.asked_round = round;
        renderRainPanel();
        var rolled = null;
        rainFlight = rainGatherMaterials().then(function (materials) {
            if (chatChangedSince(homeToken)) throw new Error('切换了聊天，本次作废。');
            rainLastRead = rainReadLine(materials);
            rolled = rainRoll(rb);
            materials.rolled = rolled;
            if (rolled) rainLog('🎲 骰子掷出：' + rolled.name + '。这一场 God 照这个调子写。');
            return callGodApi('雨', buildPrompt('rain', st), rainUserPrompt(rb, materials, mode), { max_tokens: 2500, temperature: 1, timeout_s: 300 });
        }).then(function (raw) {
            if (chatChangedSince(homeToken)) return;   // 人已经走了：作废，绝不写进别的聊天
            var fresh = rainBook();
            if (!fresh || !fresh.on || fresh.epoch !== epoch) return;   // 雨停了 / 停了又开：这一场过期
            var drop = parseRainDrop(raw);
            if (rolled) drop.tone = rolled.name.slice(0, 12);   // 骰子定的调子以骰子为准，God 自己填了别的也不算
            if (mode === 'now') {
                stageDrop(fresh, drop, '你点的', fresh.s_round + 1);
                toast('🌧 「' + (fresh.blind ? '一场雨' : drop.name) + '」已经贴上，下一条回复里落下', 'success');
            } else {
                fresh.planned = { for_round: round, drop: drop };
                rainLog('第 ' + round + ' 轮：God 写好了下一场「' + drop.name + '」。你的下一次行动之后落下。');
                toast('🌧 God 备好了一场雨，你下一次行动之后落下', 'info');
            }
            rainLog('God 这次读了：' + rainLastRead);
            saveStory();
        }).catch(function (err) {
            if (chatChangedSince(homeToken)) return;
            var msg = String(err && err.message || err);
            rainLog('✗ God 没下成这一场：' + msg + (mode === 'plan' ? '（下一轮再试）' : ''));
            if (mode !== 'plan') toast('God 没下成：' + msg, 'error');
        }).then(function () { rainFlight = null; renderRainPanel(true); });
        return rainFlight;
    }

    function rainStart() {
        if (powerGate()) return;
        var rb = rainBook();
        if (!rb) return toast('请先打开一个聊天', 'warning');
        if (rb.on) return toast('雨已经在下了。想立刻来一场就点「现在下一场」', 'info');
        if (domeOn()) return toast('萤火之罩开着，雨和坎歇着。想要这一页的东西，先去第四页收罩', 'warning');
        readFormIntoSettings();
        rb.on = true;
        rb.epoch += 1;
        if (!rb.drops.length) rb.s_round = 0;   // 有雨迹的是停了又开：轮数接着数，雨迹的轮次才对得上
        rb.last_round = rb.s_round;
        rb.asked_round = -1;
        rb.planned = null;
        rb.active = null;
        rb.used = false;
        rainLog('🌧 开雨。每 ' + rainEvery(rb) + ' 轮一场' + (rainPickNames(rb).length ? '，调子：' + rainPickNames(rb).join('、') : (rb.dice ? '，调子全凭骰子' : '，调子随 God')) + (rb.dice ? '（🎲 每一场掷骰子定）' : '') + '。God 正在读料，写第一场……');
        saveStory();
        askRainGod('now').catch(function () { });
    }

    /* 现在下一场：不等到点。备着的那场作废，God 按此刻的现场重写。 */
    function rainNow() {
        if (powerGate()) return;
        var rb = rainBook();
        if (!rb || !rb.on) return toast('先「开雨」', 'warning');
        if (domeOn()) return toast('萤火之罩开着，雨和坎歇着。想要这一页的东西，先去第四页收罩', 'warning');
        if (rainFlight) return toast('God 正在写这一场，稍等', 'info');
        readFormIntoSettings();
        rb.planned = null;
        askRainGod('now').catch(function () { });
    }

    /* 这一场不要：台上的撤下、备着的作废。雨继续，下一场到点再下。 */
    function rainSkip() {
        var rb = rainBook();
        if (!rb || (!rb.active && !rb.planned)) return;
        var names = [];
        if (rb.active) {
            names.push(rb.active.name);
            if (rb.used) retireDrop(rb);   // 已经落进正文的照实记账
            else { rb.active = null; rb.used = false; rainClearInjection(); }
        }
        if (rb.planned) { names.push(rb.planned.drop.name); rb.planned = null; }
        rainLog('第 ' + rb.s_round + ' 轮：撤下「' + names.join('」「') + '」。雨没停，到点 God 再写。');
        saveStory();
        renderRainPanel(true);
    }

    function rainStop() {
        var rb = rainBook();
        if (!rb || !rb.on) return;
        rb.on = false;
        rb.epoch += 1;
        if (rb.active && rb.used) retireDrop(rb);
        rb.active = null;
        rb.used = false;
        rb.planned = null;
        rainClearInjection();
        rainLog('第 ' + rb.s_round + ' 轮：雨停了。耳边那段话已撤下，雨迹留着，再开会接着下。');
        toast('雨停了', 'info');
        saveStory();
        renderRainPanel(true);
    }

    function rainReset() {
        var rb = rainBook();
        if (!rb) return;
        var fresh = blankRainBook();
        fresh.taste = rb.taste; fresh.tones = rb.tones; fresh.every = rb.every; fresh.blind = rb.blind; fresh.dice = rb.dice;
        fresh.epoch = rb.epoch + 1;
        story().rain_book = fresh;
        rainClearInjection();
        saveStory();
        rainLog('雨迹已清空，雨也停了。口味与间隔保留。');
        renderRainPanel(true);
    }

    /* ---- 事件 ---- */

    /* 你发消息：台上那场若已落过 → 退场记账；God 备好的那场此刻贴上。
     * 台上那场还没落过（你连发）→ 原地不动，备着的也等着，不吞。 */
    function rainOnUserMessage() {
        var rb = rainBook();
        if (!rb || !rb.on) return;
        if (domeOn()) return;   // 萤火之罩开着：歇着，不数轮、不退场、不贴——收罩后从原地接着
        rb.s_round += 1;
        if (rb.active && rb.used) {
            var gone = rb.active;
            retireDrop(rb);
            rainLog('第 ' + rb.s_round + ' 轮：「' + gone.name + '」落过了，记进雨迹。');
        }
        var p = rb.planned;
        if (!rb.active && p && p.drop && p.for_round < rb.s_round) stageDrop(rb, p.drop, '', rb.s_round);
        saveStory();
        renderRainPanel();
    }

    /* 回复落地：台上那场算落过一次（重抽再落还是「落过」）；到点就让 God 在空档里写下一场。
     * 「到点」按下一场会落在哪一轮算：下一轮 − 上一场落的那轮 ≥ 间隔。同一轮重抽不重问。 */
    function rainOnAiMessage() {
        var rb = rainBook();
        if (!rb || !rb.on) return;
        if (domeOn()) return;
        if (rb.active && !rb.used) { rb.used = true; saveStory(); }
        if (rb.planned || rainFlight) { renderRainPanel(); return; }
        if (rb.asked_round === rb.s_round) { renderRainPanel(); return; }
        if ((rb.s_round + 1) - rb.last_round < rainEvery(rb)) { renderRainPanel(); return; }
        askRainGod('plan').catch(function () { });
    }

    function rainOnChatChanged() {
        rainClearInjection();
        rainLastRead = null;
        if (!isOn()) return;   // 总电闸：只清不挂
        var rb = rainBook();
        if (!rb || !rb.on || !rb.active) return;
        rainInjectActive();
    }

    /* 「看 God 会读到什么」：不调模型，只把读料摊开。摘要标签对没对上，一眼就知道。 */
    function rainPeekMaterials() {
        var rb = rainBook();
        if (!rb) return Promise.reject(new Error('请先打开一个聊天。'));
        readFormIntoSettings();
        var homeToken = chatToken();
        return rainGatherMaterials().then(function (m) {
            if (chatChangedSince(homeToken)) return null;
            rainLastRead = rainReadLine(m);
            return { line: rainLastRead, prompt: rainUserPrompt(rb, m, 'plan') };
        });
    }

    /* ---- 面板 ---- */

    /* 迷雾山雨页顶上那一行：雨和坎各自在干什么 */
    function renderSkyStatus() {
        var st = story();
        if (!st) { $('#lcl2_sky_status').text('请先打开一个聊天'); sayStatus('mist', '请先打开一个聊天', ''); return; }
        var rb = isObject(st.rain_book) ? st.rain_book : null, bb = isObject(st.bump_book) ? st.bump_book : null;
        var bits = [];
        bits.push(rb && rb.on ? ('雨在下 · 下过 ' + rb.drops.length + ' 场') : '雨停着');
        bits.push(bb && bb.on ? ('在山路上 · 立过 ' + bb.bumps.length + ' 道坎') : '走着平路');
        var text = bits.join(' ｜ ');
        var next = '';
        if (domeOn() && ((rb && rb.on) || (bb && bb.on))) next = '萤火之罩开着，这一页先歇着';
        $('#lcl2_sky_status').text(text + (next ? '（' + next + '）' : ''));
        sayStatus('mist', text, next);
    }

    var rainDirty = false;

    function renderRainPanel(force) {
        if (panelClosed()) { syncFloater(); return; }
        var $card = $('#lcl2_rain_drop');
        if (!$card.length) return;
        syncFloater();
        renderSkyStatus();
        var rb = rainBook();
        if (!rb) {
            $card.html('<div class="lcl2-dim">（请先打开一个聊天）</div>');
            $('#lcl2_rain_trail').html('');
            $('#lcl2_rain_state').text('').hide();
            return;
        }
        var every = rainEvery(rb);

        var state = '';
        if (rb.on && domeOn()) state = '🏮 萤火之罩开着，雨先歇着，进度原地不动。收罩后接着下。';
        else if (rainFlight) state = '🌧 God 正在读料、写这一场……';
        else if (!rb.on) state = rb.drops.length ? ('雨停着 · 下过 ' + rb.drops.length + ' 场') : '';
        else if (rb.active && !rb.used) state = '🌧 「' + (rb.blind ? '一场雨' : rb.active.name) + '」贴着，下一条回复里落下。';
        else if (rb.planned) state = '🌧 下一场' + (rb.blind ? '' : '「' + rb.planned.drop.name + '」') + '已备好，你下一次行动之后落下。';
        else {
            var left = every - ((rb.s_round + 1) - rb.last_round);
            state = (rb.active ? '🌧 「' + rb.active.name + '」落下了。' : '🌧 雨在下。')
                + (left <= 0 ? '下一条回复落地后 God 就写下一场。' : ('再过 ' + left + ' 轮 God 写下一场。'));
        }
        $('#lcl2_rain_state').text(state).toggle(!!state);
        if (rainLastRead) $('#lcl2_rain_read_line').text('God 上次读了：' + rainLastRead).show();
        else $('#lcl2_rain_read_line').hide();

        $('#lcl2_rain_start').prop('disabled', rb.on || !!rainFlight);
        $('#lcl2_rain_now').prop('disabled', !rb.on || !!rainFlight);
        $('#lcl2_rain_skip').prop('disabled', !rb.on || (!rb.active && !rb.planned));
        $('#lcl2_rain_stop').prop('disabled', !rb.on);
        $('#lcl2_rain_reset').prop('disabled', !rb.drops.length || !!rainFlight);
        fillIfIdle('#lcl2_rain_taste', rb.taste);
        fillIfIdle('#lcl2_rain_every', rb.every);
        $('#lcl2_rain_blind').prop('checked', !!rb.blind);

        var chips = '';
        var chipOf = function (key, label, own) {
            var onChip = rb.tones.indexOf(key) >= 0;
            return '<button type="button" class="lcl2-chip' + (own ? ' lcl2-chip-own' : '') + (onChip ? ' lcl2-chip-on' : '') + '" data-tone="' + esc(key) + '" aria-pressed="' + (onChip ? 'true' : 'false') + '">' + esc(label) + '</button>';
        };
        var own = rainPresets();
        var ownNames = {};
        for (var o0 = 0; o0 < own.length; o0++) if (trim(own[o0].name)) ownNames[trim(own[o0].name)] = 1;
        if (!settings().rain_no_builtin) {
            for (var g = 0; g < RAIN_TONE_GROUPS.length; g++) {
                chips += '<span class="lcl2-chip-cap">' + esc(RAIN_TONE_GROUPS[g].label) + '</span>';
                for (var c = 0; c < RAIN_TONE_GROUPS[g].names.length; c++) {
                    var nm = RAIN_TONE_GROUPS[g].names[c];
                    // 仓里已经有个同名的自拟签（新版内置加进来之前拟的）：听玩家自己那份，内置的这枚不重复摆
                    if (ownNames[nm] && rb.tones.indexOf(nm) < 0) continue;
                    chips += chipOf(nm, nm, false);
                }
            }
        }
        chips += '<span class="lcl2-chip-cap">自拟</span>';
        for (var o = 0; o < own.length; o++) if (trim(own[o].name)) chips += chipOf(own[o].id, trim(own[o].name), true);
        chips += '<button type="button" class="lcl2-chip lcl2-chip-add" data-add="1" title="打开自拟预设仓，自己拟一个">＋ 自拟</button>';
        var $chips = $('#lcl2_rain_tones');
        if ($chips.data('html') !== chips) { $chips.html(chips).data('html', chips); }
        $('#lcl2_rain_no_builtin').prop('checked', !!settings().rain_no_builtin);
        $('#lcl2_rain_dice').prop('checked', !!rb.dice);
        renderRainDepot(rb, force);

        renderRainTrail(rb);

        if (!force && $card.find('textarea:focus, input:focus').length) { rainDirty = true; return; }
        rainDirty = false;
        var d = rb.active || (rb.planned && rb.planned.drop) || null;
        if (!d) {
            $card.html('<div class="lcl2-dim">' + (rb.on ? '（这会儿没有雨挂着。到点 God 会写下一场，也可以点「现在下一场」。）' : '（还没开雨。挑好口味点「开雨」，God 会读完设定和现场，写第一场。）') + '</div>');
            return;
        }
        var staged = d === rb.active;
        var badge = staged
            ? (rb.used ? '<span class="lcl2-badge lcl2-badge-used">落下了</span>' : '<span class="lcl2-badge lcl2-badge-active">贴着</span>')
            : '<span class="lcl2-badge">备着</span>';
        // 盲淋：落下来之前不给看。落过了（正文里已经演出来）就不用再藏。
        if (rb.blind && !(staged && rb.used)) {
            $card.html('<div class="lcl2-act lcl2-act-on"><div class="lcl2-clue-head">这一场 ' + badge + '</div>'
                + '<div class="lcl2-dim">盲淋：这一场已经' + (staged ? '贴上' : '备好') + '了（' + d.text.length + ' 字），落下来你就知道。想先看就取消上面的「盲淋」。</div></div>');
            return;
        }
        $card.html('<div class="lcl2-act lcl2-act-on" data-id="' + esc(d.id) + '">'
            + '<div class="lcl2-clue-head">这一场 ' + badge
            + (d.round != null ? '<span class="lcl2-dim" style="margin-left:6px">第 ' + d.round + ' 轮</span>' : '') + '</div>'
            + '<div class="lcl2-grid"><div><label class="lcl2-label">名字</label><input type="text" class="lcl2-rain-f text_pole" data-f="name" value="' + esc(d.name) + '"></div>'
            + '<div><label class="lcl2-label">调子</label><input type="text" class="lcl2-rain-f text_pole" data-f="tone" value="' + esc(d.tone) + '"></div></div>'
            + '<label class="lcl2-label">落进故事里的那件事（原样给演员；只写事件，不写谁怎么反应）</label>'
            + '<textarea class="lcl2-rain-f text_pole" data-f="text" rows="4">' + esc(d.text) + '</textarea>'
            + '<details class="lcl2-step-think"><summary class="lcl2-dim">🤫 God 给自己留的后手（不给演员；偷看会被剧透）</summary>'
            + '<textarea class="lcl2-rain-f text_pole" data-f="seed" rows="2">' + esc(d.seed) + '</textarea></details>'
            + '<div class="lcl2-dim">' + (staged ? '改了立刻重新贴上。' : '改了就按改过的落。') + '不想要这一场：点「这一场不要」，或「现在下一场」让 God 重写。</div>'
            + '</div>');
    }

    /* 自拟预设仓的列表。正在里面打字时不重画（重画会连光标带内容一起抹掉）。 */
    var depotDirty = false;

    function renderRainDepot(rb, force) {
        var $list = $('#lcl2_rain_depot_list');
        if (!$list.length) return;
        var list = rainPresets();
        $('#lcl2_rain_depot_n').text(list.length ? ('（' + list.length + ' 个）') : '');
        if (!force && $list.find('textarea:focus, input:focus').length) { depotDirty = true; return; }
        depotDirty = false;
        if (!list.length) { $list.html('<div class="lcl2-dim">（仓里还是空的。在下面拟第一个。）</div>'); return; }
        var html = '';
        for (var i = 0; i < list.length; i++) {
            var p = list[i];
            var picked = !!rb && rb.tones.indexOf(p.id) >= 0;
            html += '<div class="lcl2-depot-item" data-id="' + esc(p.id) + '">'
                + '<div class="lcl2-clue-head">自拟 ' + (i + 1)
                + (picked ? ' <span class="lcl2-badge lcl2-badge-active">这个聊天勾着</span>' : '')
                + '<span class="lcl2-depot-del" role="button" title="从仓里删掉">✕</span></div>'
                + '<input type="text" class="lcl2-depot-f text_pole" data-f="name" maxlength="' + RAIN_PRESET_NAME_MAX + '" value="' + esc(p.name) + '" placeholder="名字">'
                + '<textarea class="lcl2-depot-f text_pole" data-f="text" rows="3" placeholder="写给 God：这种雨是什么样的（可以空着，只留名字）">' + esc(p.text) + '</textarea>'
                + '</div>';
        }
        $list.html(html);
    }

    function renderRainTrail(rb) {
        var $t = $('#lcl2_rain_trail');
        if (!$t.length) return;
        if (!rb.drops.length) { $t.html('<div class="lcl2-dim">（还没下过雨）</div>'); return; }
        var html = '';
        for (var i = rb.drops.length - 1; i >= 0; i--) {
            var d = rb.drops[i];
            html += '<div class="lcl2-recap-item">'
                + '<span class="lcl2-recap-n">' + (i + 1) + '</span>'
                + '<span class="lcl2-recap-r">' + (d.round != null ? ('第 ' + d.round + ' 轮') : '—') + '</span>'
                + '<span class="lcl2-recap-t"><span class="lcl2-b">' + esc(d.name) + '</span>'
                + (trim(d.tone) ? ' <span class="lcl2-badge">' + esc(d.tone) + '</span>' : '')
                + '<br>' + esc(d.text)
                + (trim(d.seed) && !rb.blind ? '<br><span class="lcl2-dim">后手：' + esc(d.seed) + '</span>' : '')
                + '</span></div>';
        }
        $t.html(html);
    }

    /* ================================================================
     * 8b-3. 第三幕 · 崎岖（v3.15）
     *
     * 剧情雨是「不管戏怎么样，到点就下」。崎岖是有反应的：God 每隔几轮看一眼主演刚写的回复，
     * 戏够紧就放行（PASS）；事情被化解得太顺，才往下一回合立一道坎。
     * 主演模型太会解决问题、太想让每个人都好过——那就让它去解决问题：
     * God 出坎，主演过坎。两个模型打配合。
     *
     * 四条规矩：
     *   1. 坎是「反作用力」不是「新事件」：长在他们此刻想要的东西前面。与目标无关的麻烦是剧情雨的事。
     *   2. 上一道坎留着一句「怎样才算真过去」（price，只给 God 看）。下次 God 对照正文：
     *      真付了代价就放行，只是嘴上过去了就让它反弹。
     *   3. 时序与剧情雨完全相同：空档里判，你下一条消息时贴上，占一个回复位，你再发言退场。
     *      第七条注入通道（INJECT_KEY_BUMP），自己的账本（bump_book），日志记进雾林日志。
     *   4. 同一回合不既下雨又立坎：雨要落的那一轮，坎让路。只读剧情雨的账本，不写。
     * ================================================================ */

    var BUMP_DEFAULT_EVERY = 1;
    var BUMP_TEXT_MAX = 500;
    var BUMP_KEEP = 80;
    /* 崎岖度：不是「多大的灾」，是「God 多容易出手」和「过坎要付多少」 */
    var BUMP_LEVELS = {
        gentle: { name: '缓坡', hint: '明显太顺才出手，坎小：多费一番手脚就能过。', text: '缓坡：只有难处被明显轻松带过时才出手。坎要小——多费一番手脚、多绕一段路、多赔一句话就能过。拿不准就 PASS。' },
        standard: { name: '山路', hint: '太顺就出手，坎有真代价：过得去，但得付出点什么。', text: '山路：事情太顺就出手。坎要有真代价——过得去，但得付出点什么，或者做一个不那么舒服的取舍。场上已经有悬着的难处时 PASS。' },
        steep: { name: '绝壁', hint: '只要没有坎立着就出手，坎逼人取舍：两样只能留一样。', text: '绝壁：只要没有一道正立着、还没人过得去的坎，就出手。坎要逼人取舍——两样都想要的东西只能留一样，或者过坎的代价会留下以后还得还的账。只有场上的难处已经压得人喘不过气时才 PASS。' }
    };

    /* 落到演员耳边的那段话：写死，不进编辑区。
     * 剧情雨那段防的是「把事情化掉」；这一段更具体，把主演常用的四条退路挨个堵上——
     * 一句话解决、绕开、恰好早有准备、用体谅化掉。但不堵「想办法」：解决问题本来就是它的活儿。 */
    var BUMP_TRAILER = [
        '这是这个世界此刻摆在眼前的一道坎，是已经成立的事实，不是谁的打算。本回合的正文里，让它实实在在立在场上。',
        '这一回合它过不去：不许被一句话解决，不许被绕开，不许有人恰好早有准备，不许用体谅和好意把它化掉。在场的人可以开始想办法、可以试——试了要花力气，碰了壁有后果。',
        '上面只给了坎，没给反应。在场的人怎么反应、怎么应对，由你按各自的性格和此刻的处境来演；不要替玩家的角色做决定、说台词。',
        '这道坎最后怎么过、过不过得去，你不知道：不要替它收尾。不要提及这段文字本身。'
    ].join('\n');

    function blankBumpBook() {
        return {
            v: 1,
            on: false,
            epoch: 0,             // 每次上路 / 走平路 +1：飞在路上的裁决落地时对不上就作废
            level: 'standard',    // 崎岖度：gentle 缓坡 / standard 山路 / steep 绝壁
            note: '',             // 还想说的（玩家亲写）——只进 God 请求，永不注入
            every: BUMP_DEFAULT_EVERY,   // 每几轮让 God 看一眼
            s_round: 0,           // 上路以来你发了几条消息
            look_round: 0,        // 上一眼是在第几轮看的（排下一眼用）
            asked_round: -1,      // 本轮已经问过 God（重抽不重问）
            last_look: null,      // 上一眼的结果：{ round, pass, note }——给你看的，判错了你知道
            planned: null,        // God 备好的那道坎：{for_round, bump}
            active: null,         // 立在演员耳边的这一道
            used: false,          // 这一道被至少一次生成用过
            bumps: []             // 立过的：{ id, name, text, why, price, round }
        };
    }

    function bumpBook() {
        var st = story();
        if (!st) return null;
        if (!isObject(st.bump_book) || st.bump_book.v !== 1) { st.bump_book = blankBumpBook(); seedDefaults('bump', st.bump_book); }
        var bb = st.bump_book;
        if (!isArray(bb.bumps)) bb.bumps = [];
        if (!BUMP_LEVELS[bb.level]) bb.level = 'standard';
        if (typeof bb.note !== 'string') bb.note = '';
        if (typeof bb.every !== 'number') bb.every = BUMP_DEFAULT_EVERY;
        if (typeof bb.epoch !== 'number') bb.epoch = 0;
        if (typeof bb.s_round !== 'number') bb.s_round = 0;
        if (typeof bb.look_round !== 'number') bb.look_round = 0;
        if (typeof bb.asked_round !== 'number') bb.asked_round = -1;
        if (!isObject(bb.active)) bb.active = null;
        if (!isObject(bb.planned) || !isObject(bb.planned.bump)) bb.planned = null;
        if (!isObject(bb.last_look)) bb.last_look = null;
        return bb;
    }

    function bumpEvery(bb) {
        return clamp(parseInt(bb.every, 10) || BUMP_DEFAULT_EVERY, 1, 99);
    }

    // 崎岖的日志也记进迷雾山雨日志：同一页，同一本
    function bumpLog(msg) { skyLog(msg); }

    /* ---- 第七条注入通道：崎岖（depth 0，贴耳） ---- */

    function bumpInject(text) {
        var c = ctx();
        if (!isOn()) text = '';   // 总电闸（底层）
        try { c.setExtensionPrompt(INJECT_KEY_BUMP, text, 1, 0, false, 0); }
        catch (e) {
            try { c.setExtensionPrompt(INJECT_KEY_BUMP, text, 1, 0); }
            catch (e2) { log('✗ 崎岖注入口调用失败：' + (e2 && e2.message || e2)); }
        }
        noteOnAir(INJECT_KEY_BUMP, text, 0);
    }
    function bumpClearInjection() { bumpInject(''); }

    /* 只有名字和正文进演员上下文。God 看到了什么（why）、怎样才算真过去（price）不进——
     * 给了 price 就等于告诉演员这道坎怎么过。 */
    function bumpText(b) {
        var parts = ['【眼前的一道坎 · 此刻立起】'];
        if (trim(b.name)) parts.push(trim(b.name));
        parts.push(trim(b.text));
        parts.push('');
        parts.push(BUMP_TRAILER);
        return parts.join('\n');
    }

    function bumpLeak(b) {
        if (!b) return null;
        return forbidLeakCheck(b.text) || forbidLeakCheck(b.name);
    }

    function bumpInjectActive() {
        var bb = bumpBook();
        if (!bb) return;
        var b = bb.active;
        if (!bb.on || !b || !trim(b.text) || domeOn()) return bumpClearInjection();   // 萤火之罩开着：坎歇着
        var text = bumpText(b);
        if (hasResidualMacro(text)) {
            bumpLog('⚠ 这道坎里有残留宏，已拦下改为空注入。请检查它的文字。');
            return bumpClearInjection();
        }
        var leak = bumpLeak(b);   // 秘密可以后改：写下来时干净，不等于现在还干净
        if (leak) {
            bumpLog('✗ 这道坎的文字和第一幕的秘密重合（' + leak + '），已拦下，没有贴给演员。改掉重合的字它会自己重新贴上。');
            return bumpClearInjection();
        }
        bumpInject(text);
    }

    /* ---- God：提示词、解析 ---- */

    var bumpFlight = null;

    /* 雨要落的那一轮，坎让路：剧情雨正在写 / 已经备好 / 贴着还没落。只读它的账本。 */
    function rainTakesNextRound() {
        if (rainFlight) return true;
        var st = story();
        var rb = st && isObject(st.rain_book) ? st.rain_book : null;
        if (!rb || !rb.on) return false;
        return !!(rb.planned || (rb.active && !rb.used));
    }

    /* 读料与剧情雨同一套（rainGatherMaterials）：角色卡全部、人设全部、世界书全部、
     * 未隐藏楼层的摘要、最近几层全文。稳定的大块放前面，方便上游做缓存——这位 God 来得勤。 */
    function bumpUserPrompt(bb, m, mode) {
        var parts = [], i;
        if (m.card) parts.push('【角色卡（全部）】\n' + m.card);
        if (m.persona) parts.push('【user 的人设（全部）】\n' + m.persona);
        if (m.world) parts.push('【角色世界书（全部启用的条目）】\n' + m.world);
        var lv = BUMP_LEVELS[bb.level] || BUMP_LEVELS.standard;
        parts.push('【崎岖度】\n' + lv.text);
        if (trim(bb.note)) parts.push('【玩家还想说的（以这里为准；写了「不要」的绝不碰）】\n' + trim(bb.note));
        if (m.memory) parts.push('【酒馆「总结」里的摘要】\n' + m.memory);
        if (m.digest) parts.push('【故事到现在（未隐藏楼层的摘要，从旧到新）】\n' + m.digest);

        // 立过的坎：近的给全文和「怎样才算真过去」，远的只留名字
        var past = bb.bumps.slice(0);
        if (bb.active && bb.used) past.push(bb.active);
        if (past.length) {
            var lines = [], fullFrom = Math.max(0, past.length - 8);
            for (i = 0; i < past.length; i++) {
                var b = past[i];
                if (i < fullFrom) lines.push((i + 1) + '. ' + b.name);
                else lines.push((i + 1) + '. ' + (b.round != null ? ('第 ' + b.round + ' 轮 · ') : '') + b.name + '：' + b.text
                    + (trim(b.price) ? ('\n   你当时定的「怎样才算真过去」：' + trim(b.price)) : ''));
            }
            parts.push('【立过的坎（从旧到新）】\n' + lines.join('\n')
                + '\n\n对照正文看最近那一道：真付了代价就让它过去，别纠缠；只是嘴上过去了、被轻飘飘带过，就让它反弹。同一道坎不要原样再立一遍。');
        }
        // 剧情雨刚落下的事：坎可以立在它后面，不要和它打架
        if (m.rain && m.rain.length) {
            parts.push('【剧情雨最近落下的事（另一位 God 投的，已经发生）】\n' + m.rain.join('\n'));
        }
        parts.push('【此刻的现场（最近几层全文）】\n' + (m.recent || '（还没有正文）'));
        if (mode === 'force') {
            parts.push('【这一眼】\n玩家点了「现在来一道」。不做判断，直接出一道坎：它会在玩家下一次行动之后、主演的下一条回复里立起来。不可 PASS。');
        } else {
            parts.push('【这一眼】\n先判断：戏现在够不够紧？够，就 PASS。被化解得太顺，就出一道坎：它会在玩家下一次行动之后、主演的下一条回复里立起来。');
        }
        return parts.join('\n\n');
    }

    function parseBumpVerdict(raw) {
        var t = trim(trim(raw).replace(/^```\w*\s*/, '').replace(/\s*```$/, ''));
        var head = t.replace(/^[\s\-*#>「」"']+/, '');
        if (/^PASS\b/i.test(head)) {
            var rest = trim(head.replace(/^PASS\b[\s\*:：。.\-—]*/i, '').split(/\r?\n/).filter(function (l) { return trim(l); })[0] || '');
            return { pass: true, note: rest.replace(/^[\s\-*#>「」"']+/, '').slice(0, 80) };
        }
        assertNotUpstreamRefusal(t);
        var data = null;
        var jsonText = recoverJsonObject(t);
        if (jsonText) { try { data = JSON.parse(jsonText); } catch (e) { data = null; } }
        if (!isObject(data)) throw new Error('God 的回话不是 PASS 也不是合法 JSON：' + peek(t));
        var d = isObject(data.bump) ? data.bump : data;
        function f(k, max) { return trim(String(d[k] == null ? '' : d[k])).slice(0, max); }
        var bump = { id: uid('bump'), name: f('name', 24), text: f('text', BUMP_TEXT_MAX), why: f('why', 120), price: f('price', 300), round: null };
        if (!bump.text) throw new Error('God 这道坎没写正文：' + peek(t));
        if (!bump.name) bump.name = '一道坎';
        if (hasResidualMacro(bump.name + bump.text)) throw new Error('God 这道坎里有酒馆宏，安检拦下');
        var leak = bumpLeak(bump);
        if (leak) throw new Error('God 这道坎里有和第一幕秘密重合的字（' + leak + '），安检拦下');
        return { pass: false, bump: bump };
    }

    /* ---- 立 ---- */

    function retireBump(bb) {
        var b = bb.active;
        if (!b) return;
        bb.bumps.push(b);
        if (bb.bumps.length > BUMP_KEEP) bb.bumps.splice(0, bb.bumps.length - BUMP_KEEP);
        bb.active = null;
        bb.used = false;
        bumpClearInjection();
    }

    /* 立到场上。plays = 它会在第几轮的回复里立起来。 */
    function stageBump(bb, bump, why, plays) {
        var old = bb.active;
        if (old) {
            if (bb.used) retireBump(bb);
            else bumpLog('「' + old.name + '」还没立起来就被换掉了，不记进坎迹。');
        }
        bump.round = plays;
        bb.active = bump;
        bb.used = false;
        bb.planned = null;
        bumpInjectActive();
        bumpLog('第 ' + plays + ' 轮：⛰️「' + bump.name + '」贴上了' + (why ? ('——' + why) : '') + '。下一条回复里立起来。');
        saveStory();
    }

    /* God 看一眼。mode:
     *   force 你点的「现在来一道」，不许 PASS，出了当场贴上
     *   look  刚上路的第一眼，可以 PASS，出了当场贴上
     *   plan  例行的一眼，可以 PASS，出了备着等你下一条消息 */
    function askBumpGod(mode) {
        var bb = bumpBook();
        if (!bb) return Promise.reject(new Error('请先打开一个聊天。'));
        if (bumpFlight) return Promise.reject(new Error('God 正在看，稍等。'));
        var homeToken = chatToken();
        var round = bb.s_round, epoch = bb.epoch;
        var st = story();
        bb.asked_round = round;
        bb.look_round = round;
        renderBumpPanel();
        bumpFlight = rainGatherMaterials().then(function (materials) {
            if (chatChangedSince(homeToken)) throw new Error('切换了聊天，本次作废。');
            // 剧情雨最近落下的三场（已经进了正文的）：让坎接得上，不打架
            var rb = isObject(st.rain_book) ? st.rain_book : null;
            materials.rain = [];
            if (rb && isArray(rb.drops)) {
                var recent = rb.drops.slice(-3);
                if (rb.active && rb.used) recent.push(rb.active);
                recent = recent.slice(-3);
                for (var i = 0; i < recent.length; i++) materials.rain.push('· ' + recent[i].name + '：' + recent[i].text);
            }
            return callGodApi('坎', buildPrompt('bump', st), bumpUserPrompt(bb, materials, mode),
                { max_tokens: 2000, temperature: mode === 'force' ? 0.9 : 0.7, timeout_s: 300 });
        }).then(function (raw) {
            if (chatChangedSince(homeToken)) return;   // 人已经走了：作废，绝不写进别的聊天
            var fresh = bumpBook();
            if (!fresh || !fresh.on || fresh.epoch !== epoch) return;   // 已经走平路 / 停了又开：这一眼过期
            var verdict = parseBumpVerdict(raw);
            if (verdict.pass) {
                if (mode === 'force') {
                    bumpLog('God 回了 PASS（这一步不允许放行）。它说的是：' + peek(raw));
                    toast('God 没出坎，再点一次', 'warning');
                } else {
                    fresh.last_look = { round: round, pass: true, note: verdict.note };
                    bumpLog('第 ' + round + ' 轮：God 看了一眼，戏够紧，放行' + (verdict.note ? ('——' + verdict.note) : '') + '。');
                }
                saveStory();
                return;
            }
            var b = verdict.bump;
            fresh.last_look = { round: round, pass: false, note: b.why };
            if (mode === 'plan') {
                fresh.planned = { for_round: round, bump: b };
                bumpLog('第 ' + round + ' 轮：God 觉得太顺了' + (b.why ? ('（' + b.why + '）') : '') + '，备好了一道坎「' + b.name + '」。你的下一次行动之后立起来。');
                toast('⛰️ God 备好了一道坎，你下一次行动之后立起来', 'info');
            } else {
                stageBump(fresh, b, mode === 'force' ? '你点的' : (b.why || '刚上路'), fresh.s_round + 1);
                toast('⛰️ 「' + b.name + '」已经贴上，下一条回复里立起来', 'success');
            }
            saveStory();
        }).catch(function (err) {
            if (chatChangedSince(homeToken)) return;
            var msg = String(err && err.message || err);
            bumpLog('✗ God 这一眼没看成：' + msg + (mode === 'plan' ? '（下次到点再看）' : ''));
            if (mode !== 'plan') toast('God 没看成：' + msg, 'error');
        }).then(function () { bumpFlight = null; renderBumpPanel(true); });
        return bumpFlight;
    }

    function bumpStart() {
        if (powerGate()) return;
        var bb = bumpBook();
        if (!bb) return toast('请先打开一个聊天', 'warning');
        if (bb.on) return toast('已经在山路上了。想立刻来一道就点「现在来一道」', 'info');
        if (domeOn()) return toast('萤火之罩开着，雨和坎歇着。想要这一页的东西，先去第四页收罩', 'warning');
        readFormIntoSettings();
        bb.on = true;
        bb.epoch += 1;
        if (!bb.bumps.length) bb.s_round = 0;   // 有坎迹的是停了又走：轮数接着数
        bb.look_round = bb.s_round;
        bb.asked_round = -1;
        bb.planned = null;
        bb.active = null;
        bb.used = false;
        bb.last_look = null;
        bumpLog('⛰️ 上路。崎岖度：' + BUMP_LEVELS[bb.level].name + '，每 ' + bumpEvery(bb) + ' 轮 God 看一眼。它正在看现场……');
        saveStory();
        askBumpGod('look').catch(function () { });
    }

    function bumpNow() {
        if (powerGate()) return;
        var bb = bumpBook();
        if (!bb || !bb.on) return toast('先「上路」', 'warning');
        if (domeOn()) return toast('萤火之罩开着，雨和坎歇着。想要这一页的东西，先去第四页收罩', 'warning');
        if (bumpFlight) return toast('God 正在看，稍等', 'info');
        readFormIntoSettings();
        bb.planned = null;
        askBumpGod('force').catch(function () { });
    }

    /* 这一道不要：立着的撤下、备着的作废。还在山路上，下次到点 God 再看。 */
    function bumpSkip() {
        var bb = bumpBook();
        if (!bb || (!bb.active && !bb.planned)) return;
        var names = [];
        if (bb.active) {
            names.push(bb.active.name);
            if (bb.used) retireBump(bb);   // 已经立进正文的照实记账
            else { bb.active = null; bb.used = false; bumpClearInjection(); }
        }
        if (bb.planned) { names.push(bb.planned.bump.name); bb.planned = null; }
        bumpLog('第 ' + bb.s_round + ' 轮：撤下「' + names.join('」「') + '」。还在山路上，到点 God 再看。');
        saveStory();
        renderBumpPanel(true);
    }

    function bumpStop() {
        var bb = bumpBook();
        if (!bb || !bb.on) return;
        bb.on = false;
        bb.epoch += 1;
        if (bb.active && bb.used) retireBump(bb);
        bb.active = null;
        bb.used = false;
        bb.planned = null;
        bumpClearInjection();
        bumpLog('第 ' + bb.s_round + ' 轮：走平路了。耳边那段话已撤下，God 不再看，坎迹留着。');
        toast('走平路了', 'info');
        saveStory();
        renderBumpPanel(true);
    }

    function bumpReset() {
        var bb = bumpBook();
        if (!bb) return;
        var fresh = blankBumpBook();
        fresh.level = bb.level; fresh.note = bb.note; fresh.every = bb.every;
        fresh.epoch = bb.epoch + 1;
        story().bump_book = fresh;
        bumpClearInjection();
        saveStory();
        bumpLog('坎迹已清空，也走回平路了。崎岖度与间隔保留。');
        renderBumpPanel(true);
    }

    /* ---- 事件 ---- */

    /* 你发消息：立着的那道若已立过 → 退场记账；God 备好的那道此刻贴上。
     * 这一轮剧情雨有一场要落 → 坎让路，备着的再等一轮。 */
    function bumpOnUserMessage() {
        var bb = bumpBook();
        if (!bb || !bb.on) return;
        if (domeOn()) return;   // 萤火之罩开着：歇着
        bb.s_round += 1;
        if (bb.active && bb.used) {
            var gone = bb.active;
            retireBump(bb);
            bumpLog('第 ' + bb.s_round + ' 轮：「' + gone.name + '」立过了，记进坎迹。过没过得去，God 下一眼会看。');
        }
        var p = bb.planned;
        if (!bb.active && p && p.bump && p.for_round < bb.s_round && !rainTakesNextRound()) stageBump(bb, p.bump, p.bump.why, bb.s_round);
        saveStory();
        renderBumpPanel();
    }

    /* 回复落地：立着的那道算立过一次；到点就让 God 在空档里看一眼。
     * 下一轮剧情雨要落 → 这一眼不看（同一回合不既下雨又立坎）。同一轮重抽不重看。 */
    function bumpOnAiMessage() {
        var bb = bumpBook();
        if (!bb || !bb.on) return;
        if (domeOn()) return;
        if (bb.active && !bb.used) { bb.used = true; saveStory(); }
        if (bb.planned || bumpFlight) { renderBumpPanel(); return; }
        if (bb.asked_round === bb.s_round) { renderBumpPanel(); return; }
        if (bb.s_round - bb.look_round < bumpEvery(bb)) { renderBumpPanel(); return; }
        if (rainTakesNextRound()) { renderBumpPanel(); return; }
        askBumpGod('plan').catch(function () { });
    }

    function bumpOnChatChanged() {
        bumpClearInjection();
        if (!isOn()) return;   // 总电闸：只清不挂
        var bb = bumpBook();
        if (!bb || !bb.on || !bb.active) return;
        bumpInjectActive();
    }

    /* ---- 面板 ---- */

    var bumpDirty = false;

    function renderBumpPanel(force) {
        if (panelClosed()) { syncFloater(); return; }
        var $card = $('#lcl2_bump_card');
        if (!$card.length) return;
        syncFloater();
        var bb = bumpBook();
        if (!bb) {
            $card.html('<div class="lcl2-dim">（请先打开一个聊天）</div>');
            $('#lcl2_bump_trail').html('');
            $('#lcl2_bump_state').text('').hide();
            $('#lcl2_bump_look').hide();
            return;
        }
        var every = bumpEvery(bb);

        var state = '';
        if (bb.on && domeOn()) state = '🏮 萤火之罩开着，坎先歇着，进度原地不动。收罩后接着来。';
        else if (bumpFlight) state = '⛰️ God 正在看现场……';
        else if (!bb.on) state = bb.bumps.length ? ('走着平路 · 立过 ' + bb.bumps.length + ' 道坎') : '';
        else if (bb.active && !bb.used) state = '⛰️ 「' + bb.active.name + '」贴着，下一条回复里立起来。';
        else if (bb.planned) state = '⛰️ 下一道「' + bb.planned.bump.name + '」已备好，你下一次行动之后立起来。';
        else {
            var left = every - (bb.s_round - bb.look_round);
            state = (bb.active ? '⛰️ 「' + bb.active.name + '」立起来了。' : '⛰️ 在山路上。')
                + (left <= 0 ? '下一条回复落地后 God 看一眼。' : ('再过 ' + left + ' 轮 God 看一眼。'));
        }
        $('#lcl2_bump_state').text(state).toggle(!!state);
        var lk = bb.last_look;
        if (lk) {
            $('#lcl2_bump_look').text('God 上一眼（第 ' + lk.round + ' 轮）：' + (lk.pass ? '放行' : '出坎') + (trim(lk.note) ? '——' + trim(lk.note) : '')).show();
        } else $('#lcl2_bump_look').hide();

        $('#lcl2_bump_start').prop('disabled', bb.on || !!bumpFlight);
        $('#lcl2_bump_now').prop('disabled', !bb.on || !!bumpFlight);
        $('#lcl2_bump_skip').prop('disabled', !bb.on || (!bb.active && !bb.planned));
        $('#lcl2_bump_stop').prop('disabled', !bb.on);
        $('#lcl2_bump_reset').prop('disabled', !bb.bumps.length || !!bumpFlight);
        fillIfIdle('#lcl2_bump_note', bb.note);
        fillIfIdle('#lcl2_bump_every', bb.every);
        var $lv = $('#lcl2_bump_level');
        if (!$lv.is(':focus')) $lv.val(bb.level);
        $('#lcl2_bump_level_hint').text(BUMP_LEVELS[bb.level].name + '：' + BUMP_LEVELS[bb.level].hint);

        renderBumpTrail(bb);

        if (!force && $card.find('textarea:focus, input:focus').length) { bumpDirty = true; return; }
        bumpDirty = false;
        var b = bb.active || (bb.planned && bb.planned.bump) || null;
        if (!b) {
            $card.html('<div class="lcl2-dim">' + (bb.on ? '（这会儿没有坎立着。God 到点会看一眼：戏够紧就放行，太顺了才出手。）' : '（还在平路上。点「上路」，God 会先看一眼现场。）') + '</div>');
            return;
        }
        var staged = b === bb.active;
        var badge = staged
            ? (bb.used ? '<span class="lcl2-badge lcl2-badge-used">立起来了</span>' : '<span class="lcl2-badge lcl2-badge-active">贴着</span>')
            : '<span class="lcl2-badge">备着</span>';
        $card.html('<div class="lcl2-act lcl2-act-on" data-id="' + esc(b.id) + '">'
            + '<div class="lcl2-clue-head">这一道 ' + badge
            + (b.round != null ? '<span class="lcl2-dim" style="margin-left:6px">第 ' + b.round + ' 轮</span>' : '') + '</div>'
            + (trim(b.why) ? '<div class="lcl2-dim">God 看到的：' + esc(b.why) + '</div>' : '')
            + '<label class="lcl2-label">名字</label><input type="text" class="lcl2-bump-f text_pole" data-f="name" value="' + esc(b.name) + '">'
            + '<label class="lcl2-label">立到场上的那道坎（原样给演员；只写坎，不写谁怎么办）</label>'
            + '<textarea class="lcl2-bump-f text_pole" data-f="text" rows="4">' + esc(b.text) + '</textarea>'
            + '<details class="lcl2-step-think"><summary class="lcl2-dim">🤫 怎样才算真过去（God 的判据，不给演员；偷看会被剧透）</summary>'
            + '<textarea class="lcl2-bump-f text_pole" data-f="price" rows="2">' + esc(b.price) + '</textarea></details>'
            + '<div class="lcl2-dim">' + (staged ? '改了立刻重新贴上。' : '改了就按改过的立。') + '不想要这一道：点「这一道不要」，或「现在来一道」让 God 重出。</div>'
            + '</div>');
    }

    function renderBumpTrail(bb) {
        var $t = $('#lcl2_bump_trail');
        if (!$t.length) return;
        $('#lcl2_bump_trail_n').text(bb.bumps.length ? ('（' + bb.bumps.length + ' 道）') : '');
        if (!bb.bumps.length) { $t.html('<div class="lcl2-dim">（还没立过坎）</div>'); return; }
        var html = '';
        for (var i = bb.bumps.length - 1; i >= 0; i--) {
            var b = bb.bumps[i];
            html += '<div class="lcl2-recap-item">'
                + '<span class="lcl2-recap-n">' + (i + 1) + '</span>'
                + '<span class="lcl2-recap-r">' + (b.round != null ? ('第 ' + b.round + ' 轮') : '—') + '</span>'
                + '<span class="lcl2-recap-t"><span class="lcl2-b">' + esc(b.name) + '</span><br>' + esc(b.text)
                + (trim(b.why) ? '<br><span class="lcl2-dim">God 看到的：' + esc(b.why) + '</span>' : '')
                + (trim(b.price) ? '<br><span class="lcl2-dim">怎样才算真过去：' + esc(b.price) + '</span>' : '')
                + '</span></div>';
        }
        $t.html(html);
    }

    /* ================================================================
     * 8c. 使用感（v3.11）
     *
     * 这一节全是「面板怎么待人」的事：删了能撤、报错上墙、浮标带状态、
     * 引路条、记住开合、说明收放、靠边停、分镜搬家。
     * 没有一行碰注入和三幕的流水线——读的是账本，写的只有界面偏好
     * 和玩家亲手点的那一下。
     * ================================================================ */

    function uiPrefs() { return settings().ui; }

    /* ---- 撤销 ----
     * 线索 / 幕 / 步骤的 ✕ 是点了就删。手指一滑删错一条，以前只能重写。
     * 现在删完面板底边冒一条「已删除 · 撤销」，留 8 秒；只留最近一次。
     * 放回去之前再对一遍现场：换了聊天、已经开演、已经推进，就不放。 */
    var UNDO_MS = 8000;
    var undoSlot = null;
    var undoTimer = null;

    function putBack(arr, idx, item) {
        arr.splice(Math.max(0, Math.min(idx, arr.length)), 0, item);
    }

    function offerUndo(label, restore) {
        clearUndo();
        undoSlot = { restore: restore, token: chatToken() };
        $('#lcl2_undo_text').text(label);
        $('#lcl2_undo').show();
        undoTimer = setTimeout(clearUndo, UNDO_MS);
    }

    function clearUndo() {
        if (undoTimer) { clearTimeout(undoTimer); undoTimer = null; }
        undoSlot = null;
        $('#lcl2_undo').hide();
    }

    function runUndo() {
        var slot = undoSlot;
        clearUndo();
        if (!slot) return;
        if (chatChangedSince(slot.token)) return toast('已经换了聊天，撤销不了了', 'warning');
        try { slot.restore(); } catch (e) { toast('撤销失败：' + (e && e.message || e), 'error'); }
    }

    /* ---- 报错上墙 ----
     * 三本日志里 ✗ 开头的那条，以前要翻到页底那一格才看得见。
     * 现在最近一条直接挂在对话框里；不在当前页的，那一页的页签上亮一个红点。
     * 只记在内存里：点「看日志」或 ✕ 就算知道了，换聊天、过一刻钟自动撤。 */
    var ALERT_TTL_MS = 15 * 60 * 1000;
    var alerts = { veil: null, act: null, mist: null, dome: null };

    function noteAlert(page, msg) {
        if (rehearsal) {
            if (/^[✗⚠]/.test(String(msg))) rehearsal.blocked = true;
            return;
        }
        msg = String(msg);
        if (msg.charAt(0) !== '✗') return;
        alerts[page] = { msg: trim(msg.slice(1)), at: Date.now() };
        try { renderAlerts(); syncFloater(); } catch (e) { }
    }

    function liveAlert(page) {
        var a = alerts[page];
        if (a && Date.now() - a.at > ALERT_TTL_MS) { alerts[page] = null; return null; }
        return a || null;
    }

    function clearAlert(page) {
        alerts[page] = null;
        renderAlerts();
        syncFloater();
    }

    function clearAlerts() {
        alerts.veil = alerts.act = alerts.mist = alerts.dome = null;
        renderAlerts();
        syncFloater();
    }

    function renderAlerts() {
        if (panelClosed()) return;
        var $root = $('#' + PANEL_ID);
        if (!$root.length) return;
        var page = settings().page || 'veil';
        var a = liveAlert(page);
        var $a = $root.find('.lcl2-status-alert');
        if (a) $a.find('.lcl2-alert-text').text(a.msg);
        $a.toggle(!!a);
        $root.find('.lcl2-mode').each(function () {
            var pg = String($(this).data('page'));
            $(this).toggleClass('lcl2-mode-alert', pg !== page && !!liveAlert(pg));
        });
    }

    /* 打开某一格并滚过去（引路条、「看日志」共用） */
    function jumpToSec(key) {
        var $d = $('#' + PANEL_ID + ' details[data-sec="' + key + '"]');
        if (!$d.length) return;
        $d.parents('details').prop('open', true);
        $d.prop('open', true);
        try { $d[0].scrollIntoView({ block: 'start', behavior: 'smooth' }); }
        catch (e) { try { $d[0].scrollIntoView(); } catch (e2) { } }
    }

    /* ---- 浮标状态 ----
     * 不开面板也知道它在干嘛：
     *   off   总闸拉着（褪成黑白）
     *   alert 有一条没看的报错（红色「!」角标）
     *   busy  正在编译 / 切星 / 想步骤 / 调度员、领航员、God 在路上（「…」角标）
     *   lit   有东西挂着：线索点亮、幕本开演、步骤推进、人在林中、雨在下（提着亮灯，会动）
     *   idle  什么都没挂（灯灭着，不动） */
    var FLOATER_TITLE = {
        off: '小萤火 · 总闸拉着',
        alert: '小萤火 · 有一条报错，点开看',
        busy: '小萤火 · 正在干活',
        lit: '小萤火 · 灯亮着',
        idle: '小萤火'
    };

    function floaterState() {
        if (!isOn()) return 'off';
        if (liveAlert('veil') || liveAlert('act') || liveAlert('mist') || liveAlert('dome')) return 'alert';
        if (turnBusy()) return 'busy';
        var st = story();
        if (!st) return 'idle';
        if (st.status === 'lit') return 'lit';
        // 只读账本，不经过 actBook() 这些会顺手建账本的入口
        var ab = st.act_book, sb = st.step_book, mb = st.mist_book, rb = st.rain_book, bb = st.bump_book;
        if (isObject(ab) && ab.locked && !ab.finished) return 'lit';
        if (isObject(sb) && sb.on) return 'lit';
        if (isObject(mb) && mb.on) return 'lit';
        if (isObject(rb) && rb.on) return 'lit';
        if (isObject(bb) && bb.on) return 'lit';
        return 'idle';
    }

    function syncFloater() {
        if (rehearsal) return;
        var $f = $('#lcl2_floater');
        if (!$f.length) return;
        var s;
        try { s = floaterState(); } catch (e) { s = 'idle'; }
        if ($f.attr('data-state') !== s) $f.attr('data-state', s).attr('title', FLOATER_TITLE[s] || '小萤火');
    }

    /* ---- 引路条 ----
     * 新聊天打开是一整面配置，不知道先点哪儿。每页顶上给一排步子：
     * 做完的打勾，当前该做的那一步是黄的，点一下就打开那一格滚过去。
     * 该页的东西一旦跑起来（点亮 / 开演 / 入林），引路条自己退场。 */
    function guideSteps(page, st, s) {
        if (!st) return null;
        var steps = [];
        if (page === 'veil') {
            if (st.status === 'lit' || st.status === 'finished') return null;
            var hasClues = st.clues.length > 0;
            steps.push({ label: '接连接', sec: 'veil.conn', done: !!(s.use_tavern || trim(s.api.url)) || hasClues });
            steps.push({ label: '写秘密', sec: 'veil.story', done: !!trim(st.hidden_secret) });
            // AI 监督不编译：God 现场设计，写完秘密直接点亮
            if (st.config.run_mode !== 'supervise') steps.push({ label: '编译', sec: 'veil.story', done: hasClues });
            steps.push({ label: '点亮', sec: 'veil.run', done: false });
        } else if (page === 'act') {
            var ab = st.act_book, sb = st.step_book;
            if (isObject(ab) && ab.locked) return null;
            if (isObject(sb) && isArray(sb.steps) && sb.steps.length) return null;   // 只玩剧情步骤的人不需要被催着备幕本
            var acts = isObject(ab) && isArray(ab.acts) ? ab.acts.length : 0;
            // 手写幕本 + 轮钟一条连接都不用：有幕了就算过
            steps.push({ label: '接连接', sec: 'act.conn', done: !!(s.act_api.use_tavern || trim(s.act_api.url)) || acts > 0 });
            steps.push({ label: '备幕本', sec: 'act.board', done: acts > 0 });
            steps.push({ label: '开演', sec: 'act.run', done: false });
        } else if (page === 'mist') {
            // 迷雾山雨页：主路是剧情雨；崎岖是可选的，不催。雨或坎任一样跑起来，引路条退场
            var rb = st.rain_book, bb = st.bump_book;
            if ((isObject(rb) && rb.on) || (isObject(bb) && bb.on)) return null;
            steps.push({ label: '接连接', sec: 'mist.conn', done: !!trim(s.mist_api.url) });
            steps.push({ label: '挑口味', sec: 'mist.rain', done: !!(isObject(rb) && (rainPicks(rb).length || trim(rb.taste))) });
            steps.push({ label: '开雨', sec: 'mist.rain', done: false });
        } else if (page === 'dome') {
            // 萤火之罩：底稿可以不写（God 按角色卡布局），所以只要写了或勾了探案就算过
            var mb = st.mist_book;
            if (isObject(mb) && mb.on) return null;
            steps.push({ label: '接连接', sec: 'dome.conn', done: !!trim(s.dome_api.url) });
            steps.push({ label: '写底稿', sec: 'dome.premise', done: !!(isObject(mb) && (trim(mb.premise) || mb.case_on)) });
            steps.push({ label: '入罩', sec: 'dome.run', done: false });
        } else return null;
        var cur = -1, i;
        for (i = 0; i < steps.length; i++) if (!steps[i].done) { cur = i; break; }
        for (i = 0; i < steps.length; i++) steps[i].cur = (i === cur);
        return steps;
    }

    var guideCache = null;
    function renderGuide() {
        if (panelClosed()) return;
        var $g = $('#lcl2_guide');
        if (!$g.length) return;
        var steps = null;
        try { steps = guideSteps(settings().page || 'veil', story(), settings()); } catch (e) { steps = null; }
        var html = '';
        if (steps) {
            html = '<span class="lcl2-guide-t">怎么开始</span>';
            for (var i = 0; i < steps.length; i++) {
                html += '<span class="lcl2-guide-step' + (steps[i].done ? ' lcl2-guide-done' : '') + (steps[i].cur ? ' lcl2-guide-cur' : '')
                    + '" role="button" data-sec="' + steps[i].sec + '"><span class="lcl2-guide-n">' + (steps[i].done ? '✓' : (i + 1)) + '</span>' + esc(steps[i].label) + '</span>';
            }
        }
        if (html === guideCache) return;   // 没变就不重画，免得打字时一闪一闪
        guideCache = html;
        $g.html(html).toggle(!!html);
    }

    /* ---- 记住开合 + 说明收放 ----
     * 分格开着还是关着、哪几格的讲解收起来了，都记进设置，刷新、换聊天回来还在原处。
     * 讲解第一次有用，第十次就是要滑过去的墙——每格标题上一个「？」，点一下收，再点回来。
     * 复盘那一格不记：它什么时候出现由揭底决定。 */
    var uiApplying = false;

    function ownHelp($d) {
        return $d.find('.lcl2-help').filter(function () {
            return $(this).closest('details[data-sec]')[0] === $d[0];
        });
    }

    function setHelpHidden($d, hide) {
        var key = $d.attr('data-sec');
        if (!key) return;
        var ui = uiPrefs();
        if (hide) ui.nohelp[key] = 1; else delete ui.nohelp[key];
        $d.toggleClass('lcl2-nohelp', !!hide);
        ownHelp($d).toggleClass('lcl2-help-off', !!hide);
    }

    function applyUiMemory() {
        var ui = uiPrefs();
        uiApplying = true;
        $('#' + PANEL_ID).find('details[data-sec]').each(function () {
            var key = this.getAttribute('data-sec');
            var $d = $(this);
            if (key !== 'veil.recap' && Object.prototype.hasOwnProperty.call(ui.open, key)) this.open = !!ui.open[key];
            var $help = ownHelp($d);
            if (!$help.length) return;
            $d.children('summary').append('<span class="lcl2-help-btn" role="button" title="收起 / 展开这一格的说明">？</span>');
            var hide = !!ui.nohelp[key];
            $d.toggleClass('lcl2-nohelp', hide);
            $help.toggleClass('lcl2-help-off', hide);
        });
        // toggle 事件是排队触发的，等它们过去再开始记
        setTimeout(function () { uiApplying = false; }, 80);
    }

    /* ---- 靠边停（宽屏）----
     * 面板默认盖在聊天正中，调一下设置就看不见正文。宽屏上可以让它贴右边站着。
     * 窄屏（手机）没有这个键，样式里也不认这个 class。 */
    function applyDock() {
        var on = !!uiPrefs().dock;
        $('#' + PANEL_ID).toggleClass('lcl2-docked', on);
        $('#lcl2_dock').text(on ? '中' : '侧').attr('title', on ? '现在靠右停着，点一下回到中间' : '靠右停：边看正文边调');
    }

    function toggleDock() {
        var ui = uiPrefs();
        ui.dock = !ui.dock;
        saveSettings();
        applyDock();
    }

    /* ---- 搬家 ----
     * 写好的一套东西想带到另一个聊天，以前只能手抄。v3.11 先搬了第二幕，v3.12 三幕都能搬。
     * 走剪贴板不走文件：手机 WebView 里下载和选文件都是坑，复制粘贴哪儿都通。
     * 只搬剧本，不搬进度：线索回到「没发过」，幕本从第一幕开演。
     * 导入的东西和手写的走同一道闸：线索过 vetClues（禁词 / 残留宏 / 秘密重合），
     * 「不准」与步骤过六字重合，「演什么」与幕名过八字重合。包是文本，谁都能改，不能信。 */
    var BOARD_TAG = 'luciole-storyboard';

    function packBoard(ab, sb, st, mb, rb) {
        var out = { luciole: BOARD_TAG, v: 2, outline: '', acts: [], wish: '', steps: [] };
        var i;
        if (ab) {
            out.outline = ab.outline || '';
            for (i = 0; i < ab.acts.length; i++) {
                out.acts.push({ name: ab.acts[i].name, play: ab.acts[i].play, forbid: ab.acts[i].forbid, done: ab.acts[i].done, rounds: ab.acts[i].rounds || 0 });
            }
        }
        if (sb) {
            out.wish = trim(sb.wish_base) || sb.wish || '';
            for (i = 0; i < sb.steps.length; i++) out.steps.push({ name: sb.steps[i].name, text: sb.steps[i].text });
        }
        if (st) {
            var cfg = st.config || {};
            var v = {
                secret: st.hidden_secret || '', banned: (st.banned_words || []).slice(0),
                protected_words: (st.protected_words || []).slice(0),
                kind: cfg.kind, run_mode: cfg.run_mode, order_mode: cfg.order_mode, intensity: cfg.intensity,
                interval: cfg.interval, total_rounds: cfg.total_rounds,
                clues: [], answer: '', oneline: '', habits: null
            };
            // AI 监督的线索是 God 现场写给那一刻的，不是备料，不搬
            if (cfg.run_mode !== 'supervise') for (i = 0; i < st.clues.length; i++) v.clues.push(st.clues[i].text);
            if (isObject(st.verdict)) { v.answer = st.verdict.answer || ''; v.oneline = st.verdict.oneline || ''; }
            if (isObject(st.habits)) {
                v.habits = { speech: (st.habits.speech || []).slice(0), tone: (st.habits.tone || []).slice(0), habits: (st.habits.habits || []).slice(0) };
            }
            out.veil = v;
        }
        if (mb) out.mist = { premise: mb.premise || '', interval: mb.interval };
        // 雨只搬口味，不搬雨迹：下过的雨是那个聊天里发生过的事
        // 自拟的签按「名字 + 说明」带走，不带 id：换一个酒馆，那边的仓里没有这个 id
        if (rb) {
            var picked = rainPicks(rb), builtin = [], ownDefs = [];
            for (i = 0; i < picked.length; i++) {
                if (picked[i].own) ownDefs.push({ name: picked[i].name, text: picked[i].text });
                else builtin.push(picked[i].name);
            }
            out.rain = { taste: rb.taste || '', tones: builtin, own: ownDefs, every: rb.every, dice: !!rb.dice };
        }
        return JSON.stringify(out, null, 1);
    }

    function strList(x, max) {
        var out = [];
        if (!isArray(x)) return out;
        for (var i = 0; i < x.length && out.length < max; i++) {
            var t = trim(typeof x[i] === 'string' ? x[i] : '');
            if (t) out.push(t);
        }
        return out;
    }
    function oneOf(v, list, dflt) { return list.indexOf(v) >= 0 ? v : dflt; }

    function unpackBoard(text) {
        var raw = String(text || '');
        var a = raw.indexOf('{'), b = raw.lastIndexOf('}');
        if (a < 0) throw new Error('没找到可导入的内容——要粘的是「复制」出来的那一整段。');
        var obj = null;
        // 有开头没结尾 = 粘的时候被截断了，和「改坏了」是同一句人话
        if (b > a) { try { obj = JSON.parse(raw.slice(a, b + 1)); } catch (e) { obj = null; } }
        if (obj === null) throw new Error('内容不完整或被改坏了，读不出来。回原来的聊天重新复制一次。');
        if (!isObject(obj) || obj.luciole !== BOARD_TAG) throw new Error('这不是小萤火导出的内容。');
        var acts = [], steps = [], i, x;
        var ra = isArray(obj.acts) ? obj.acts : [], rs = isArray(obj.steps) ? obj.steps : [];
        for (i = 0; i < ra.length && acts.length < ACT_MAX; i++) {
            x = ra[i];
            if (!isObject(x) || !trim(x.name)) continue;
            acts.push({
                name: String(x.name), play: String(x.play || ''), forbid: String(x.forbid || ''), done: String(x.done || ''),
                rounds: clamp(parseInt(x.rounds, 10) || 0, 0, 999)
            });
        }
        for (i = 0; i < rs.length && steps.length < STEP_MAX; i++) {
            x = rs[i];
            if (!isObject(x) || !trim(x.text)) continue;
            steps.push({ name: String(x.name || ''), text: String(x.text) });
        }
        var veil = null, mist = null;
        var rv = obj.veil;
        if (isObject(rv) && (trim(rv.secret) || (isArray(rv.protected_words) && rv.protected_words.length) || (isArray(rv.clues) && rv.clues.length))) {
            veil = {
                secret: typeof rv.secret === 'string' ? rv.secret : '',
                banned: strList(rv.banned, 60),
                protected_words: strList(rv.protected_words, 200),
                kind: rv.kind === 'case' ? 'case' : 'secret',
                run_mode: oneOf(rv.run_mode, ['uniform', 'smart', 'supervise'], 'uniform'),
                order_mode: oneOf(rv.order_mode, ['sequential', 'tiered', 'random'], 'sequential'),
                intensity: oneOf(rv.intensity, ['gentle', 'standard', 'clear'], 'standard'),
                interval: clamp(parseInt(rv.interval, 10) || 10, 1, 999),
                total_rounds: clamp(parseInt(rv.total_rounds, 10) || 100, 1, 9999),
                clues: strList(rv.clues, 200),
                answer: typeof rv.answer === 'string' ? rv.answer : '',
                oneline: typeof rv.oneline === 'string' ? rv.oneline : '',
                habits: isObject(rv.habits) ? { speech: strList(rv.habits.speech, 40), tone: strList(rv.habits.tone, 40), habits: strList(rv.habits.habits, 40) } : null
            };
        }
        if (isObject(obj.mist) && trim(obj.mist.premise)) {
            mist = { premise: String(obj.mist.premise), interval: clamp(parseInt(obj.mist.interval, 10) || 4, 1, 99) };
        }
        var rain = null;
        var rainOwn = [];
        if (isObject(obj.rain) && isArray(obj.rain.own)) {
            for (i = 0; i < obj.rain.own.length && rainOwn.length < 60; i++) {
                x = obj.rain.own[i];
                if (!isObject(x) || typeof x.name !== 'string' || !trim(x.name)) continue;
                rainOwn.push({ name: trim(x.name).slice(0, 12), text: typeof x.text === 'string' ? trim(x.text).slice(0, 600) : '' });
            }
        }
        if (isObject(obj.rain) && (trim(obj.rain.taste) || (isArray(obj.rain.tones) && obj.rain.tones.length) || rainOwn.length)) {
            rain = { taste: typeof obj.rain.taste === 'string' ? obj.rain.taste.slice(0, 2000) : '', tones: strList(obj.rain.tones, 24), own: rainOwn, every: clamp(parseInt(obj.rain.every, 10) || 3, 1, 99), dice: obj.rain.dice === true };
        }
        if (!acts.length && !steps.length && !veil && !mist && !rain) throw new Error('这段里是空的，没有可导入的东西。');
        return {
            outline: typeof obj.outline === 'string' ? obj.outline : '',
            acts: acts,
            wish: typeof obj.wish === 'string' ? obj.wish : '',
            steps: steps,
            veil: veil,
            mist: mist,
            rain: rain
        };
    }

    /* 导入：包里带了哪一幕就换哪一幕，没带的不动。
     * 先把所有「现在不能导」的情况查完再动手——要么全进，要么一样都不动。成功返回 true。 */
    function importBoard(board) {
        var st = story(), ab = actBook(), sb = stepBook(), mb = mistBook();
        if (!st || !ab || !sb) { toast('请先打开一个聊天', 'warning'); return false; }
        if (board.veil && st.status === 'lit') { toast('线索正点亮着，先熄灭才能导入第一幕', 'warning'); return false; }
        if (board.veil && compileState.running) { toast('正在编译，等它写完再导入第一幕', 'warning'); return false; }
        if (board.acts.length && ab.locked) { toast('已开演，先收起才能导入幕本', 'warning'); return false; }
        if (board.steps.length && sb.on) { toast('步骤正在推进，先「停」才能导入', 'warning'); return false; }
        if (board.mist && mb && mb.on) { toast('罩还开着，先收罩才能导入世界底稿', 'warning'); return false; }

        var blocked = 0, i, a, s, what = [];
        // 第一幕先进：后面的「不准」和步骤要拿新秘密来查
        if (board.veil) {
            var v = board.veil;
            st.hidden_secret = v.secret;
            st.banned_words = v.banned;
            st.protected_words = v.protected_words || [];
            st.config.kind = v.kind;
            st.config.run_mode = v.run_mode;
            st.config.order_mode = v.order_mode;
            st.config.intensity = v.intensity;
            st.config.interval = v.interval;
            st.config.total_rounds = v.total_rounds;
            var vet = vetClues(v.clues, st);
            blocked += vet.rejected.length;
            var clues = [];
            for (i = 0; i < vet.pass.length; i++) clues.push({ id: uid('clue'), text: vet.pass[i], used: false, delivered_count: 0 });
            st.clues = clues;
            if (clues.length) st.config.clue_count = clues.length;
            st.clock = blankStory().clock;
            st.draft = null;
            st.reveal_at = null; st.reveal_round = 0;
            var vd = blankVerdict();
            vd.answer = v.answer; vd.oneline = v.oneline;
            st.verdict = vd;
            st.status = clues.length ? 'compiled' : 'empty';
            if (v.habits) {
                var hb = { speech: [], tone: [], habits: [], at: nowIso() };
                var cols = ['speech', 'tone', 'habits'];
                for (var c = 0; c < cols.length; c++) {
                    for (i = 0; i < v.habits[cols[c]].length; i++) {
                        if (vetHabitLine(v.habits[cols[c]][i], st)) { blocked++; continue; }
                        hb[cols[c]].push(v.habits[cols[c]][i]);
                    }
                }
                st.habits = hb;
            }
            clearInjection();
            log('导入第一幕：秘密' + (clues.length ? '、' + clues.length + ' 条线索' : '') + (v.habits ? '、习性单' : '') + '。进度从头算，过一眼再点亮。');
            what.push('第一幕（' + clues.length + ' 条线索）');
        }
        if (board.acts.length) {
            var acts = [];
            for (i = 0; i < board.acts.length; i++) {
                a = blankAct(board.acts[i].name, board.acts[i].play, board.acts[i].done, board.acts[i].forbid, 'hand');
                a.rounds = board.acts[i].rounds;
                if (forbidLeakCheck(a.forbid)) { a.forbid = ''; blocked++; }
                if (forbidLeakCheck(a.play, PROSE_LEAK_WINDOW)) { a.play = ''; blocked++; }
                if (forbidLeakCheck(a.name, PROSE_LEAK_WINDOW)) { a.name = '第 ' + (acts.length + 1) + ' 幕'; blocked++; }
                acts.push(a);
            }
            ab.acts = acts;
            ab.current_idx = -1;
            ab.finished = false;
            if (board.outline) ab.outline = board.outline;
            what.push(ab.acts.length + ' 幕');
        }
        if (board.steps.length) {
            var steps = [];
            for (i = 0; i < board.steps.length; i++) {
                s = blankStep(trim(board.steps[i].name) || ('第 ' + (steps.length + 1) + ' 步'), board.steps[i].text, 'hand');
                if (forbidLeakCheck(s.text)) { blocked++; continue; }
                steps.push(s);
            }
            sb.steps = steps;
            sb.cursor = -1;
            sb.served = 0;
            sb.used = false;
            sb.finished = false;
            if (board.wish) { sb.wish = board.wish; sb.wish_base = board.wish; }
            what.push(sb.steps.length + ' 步');
        }
        if (board.acts.length || board.steps.length) {
            actLog('导入分镜：' + (board.acts.length ? ab.acts.length + ' 幕' : '') + (board.acts.length && board.steps.length ? '、' : '') + (board.steps.length ? sb.steps.length + ' 步' : '') + '。过一眼再开演。');
        }
        if (board.mist && mb) {
            mb.premise = board.mist.premise.slice(0, 60000);
            mb.interval = board.mist.interval;
            mistLog('导入世界底稿。足迹不动；点「入罩」God 按新底稿布第一处。');
            what.push('世界底稿');
        }
        var rb = board.rain ? rainBook() : null;
        if (rb) {
            rb.taste = board.rain.taste;
            rb.tones = board.rain.tones.filter(function (t) { return RAIN_TONES.indexOf(t) >= 0; });
            // 自拟的签：仓里有同名的就用那个（不覆盖你现在的说明），没有就存一个新的
            var ownIn = board.rain.own || [], added = 0;
            for (i = 0; i < ownIn.length; i++) {
                var have = null, list = rainPresets();
                for (var q = 0; q < list.length; q++) if (trim(list[q].name) === ownIn[i].name) { have = list[q]; break; }
                if (!have) {
                    var made = addRainPreset(ownIn[i].name, ownIn[i].text);
                    if (typeof made === 'string') continue;   // 撞了内置名 / 仓满了：跳过这一个
                    have = made; added++;
                }
                if (rb.tones.indexOf(have.id) < 0) rb.tones.push(have.id);
            }
            rb.every = board.rain.every;
            rb.dice = !!board.rain.dice;
            rainLog('导入雨的口味' + (added ? '，自拟预设仓多了 ' + added + ' 个' : '') + '。雨迹不动；下一场 God 按新口味写。');
            what.push('雨的口味');
        }
        saveStory();
        if (blocked) (board.veil ? log : actLog)('⚠ 导入时有 ' + blocked + ' 处没过本地安检（含禁词、残留宏，或与第一幕的秘密重合），已拦下：线索与步骤跳过，「不准」「演什么」清空。请手动补。');
        toast('已导入 ' + what.join('、') + (blocked ? '；' + blocked + ' 处没过安检，已拦下' : ''), blocked ? 'warning' : 'success');
        renderActPanel(true);
        return true;
    }

    function bindUxEvents($root) {
        $root.on('click', '#lcl2_undo_go', runUndo);

        $root.on('click', '.lcl2-alert-go', function () {
            var page = settings().page || 'veil';
            clearAlert(page);
            jumpToSec(page + '.log');
        });
        $root.on('click', '.lcl2-alert-x', function () { clearAlert(settings().page || 'veil'); });

        $root.on('click', '.lcl2-guide-step', function () { jumpToSec(String($(this).attr('data-sec'))); });

        // 「？」在 summary 里：不拦默认动作的话，点它会连带把整格开合一次
        $root.on('click', '.lcl2-help-btn', function (e) {
            e.preventDefault();
            e.stopPropagation();
            var $d = $(this).closest('details[data-sec]');
            var hide = !$d.hasClass('lcl2-nohelp');
            setHelpHidden($d, hide);
            if (!hide) $d.prop('open', true);   // 想看说明的人，格子得是开着的
            saveSettings();
        });
        $root.on('click', '#lcl2_help_none, #lcl2_help_all', function () {
            var hide = this.id === 'lcl2_help_none';
            $root.find('details[data-sec]').each(function () {
                var $d = $(this);
                if ($d.children('summary').children('.lcl2-help-btn').length) setHelpHidden($d, hide);
            });
            saveSettings();
            toast(hide ? '说明都收起来了。哪一格想再看，点它标题上的「？」' : '说明都展开了', 'info');
        });

        $root.on('click', '#lcl2_dock', toggleDock);

        $root.on('click', '.lcl2-conn-copy', function () {
            var from = String($(this).attr('data-from')), to = String($(this).attr('data-to'));
            var s = readFormIntoSettings();
            if (!isObject(s[from]) || !trim(s[from].url)) return toast('「' + connPageName(from) + '」页还没填连接地址，没东西可抄', 'warning');
            var differs = s[to].url !== s[from].url || s[to].key !== s[from].key || s[to].model !== s[from].model;
            if (!differs) return toast('两页的连接已经一样了', 'info');
            if (trim(s[to].url) && !window.confirm('本页已经填了连接，抄过来会覆盖。确定？')) return;
            copyConnProfile(s, from, to);
            saveSettings();
            renderPanel();
            toast('已把「' + connPageName(from) + '」的连接抄到本页。之后两页各改各的，互不影响。', 'success');
        });

        // 记住开合。toggle 事件不冒泡，只能在捕获阶段听
        var el = $root[0];
        if (el && el.addEventListener) {
            el.addEventListener('toggle', function (e) {
                var d = e.target;
                if (uiApplying || !d || !d.getAttribute) return;
                var key = d.getAttribute('data-sec');
                if (!key || key === 'veil.recap') return;
                uiPrefs().open[key] = !!d.open;
                saveSettings();
            }, true);
        }
    }

    /* ================================================================
     * 8d. 幕后（v3.12）
     *
     * 三幕共用的四样东西：看演员此刻耳边挂着什么、小萤火自己花了多少、
     * 删楼之后问一句、把整个聊天的剧本搬走。外加步骤的「接着想下一段」。
     * 仍然不新增注入通道：这里对注入口只读不写。
     * ================================================================ */

    /* ---- 改了秘密：正挂着的五样重新过一遍闸 ----
     * 五个注入函数自己带闸（撞了秘密就空着不挂），这里只是让它们重走一遍。 */
    function regateOnAir() {
        var st = story();
        if (!st || !isOn()) return;
        for (var i = 0; i < st.clues.length; i++) if (st.clues[i].blocked) requeueClue(st, st.clues[i]);
        var clue = st.status === 'lit' && activeClue(st);
        if (clue) injectText(clue.text);
        try {
            var ab = st.act_book;
            if (isObject(ab) && ab.locked && ab.current_idx >= 0 && ab.acts[ab.current_idx]) actInjectText(ab.acts[ab.current_idx]);
        } catch (e) { }
        try { if (isObject(st.step_book) && st.step_book.on) stepInjectCurrent(); } catch (e) { }
        try {
            var mb = st.mist_book;
            if (isObject(mb) && mb.on && currentScene(mb)) mistInjectScene(currentScene(mb));
            if (isObject(mb) && mb.on && mb.event) domeInjectEvent();
        } catch (e) { }
        try { if (isObject(st.rain_book) && st.rain_book.on && st.rain_book.active) rainInjectActive(); } catch (e) { }
        try { if (isObject(st.bump_book) && st.bump_book.on && st.bump_book.active) bumpInjectActive(); } catch (e) { }
        renderPanel();
    }

    /* ---- 👂 演员此刻耳边 ----
     * 面板上的「挂着」「贴着」是小萤火以为的；这里是酒馆注入口里真的有的。
     * 优先从酒馆的 extensionPrompts 读回来（那是它下一次组装提示词时会用的原件），
     * 读不到（老酒馆没暴露）才退回我们自己每次写入时记的那份。
     * 顺序按离演员下一句回复的远近排：越靠上越近。 */
    var ONAIR_CHANNELS = [
        [INJECT_KEY_DOME, '罩内这一手', '萤火之罩 · 贴耳'],
        [INJECT_KEY_BUMP, '崎岖', '迷雾山雨 · 贴耳'],
        [INJECT_KEY_RAIN, '剧情雨', '迷雾山雨 · 贴耳'],
        [INJECT_KEY_STEP, '剧情步骤', '第二幕 · 贴耳'],
        [INJECT_KEY, '线索', '第一幕'],
        [INJECT_KEY_BRIEF, '随身须知', '手动 · 一次性'],
        [INJECT_KEY_ACT, '幕本', '第二幕 · 常驻'],
        [INJECT_KEY_MIST, '此刻所在', '萤火之罩 · 常驻']
    ];
    var onAirMemo = {};
    var onAirTimer = null;

    function noteOnAir(key, text, depth) {
        if (rehearsal) return;
        clearTurnPreview();
        onAirMemo[key] = { text: String(text || ''), depth: depth };
        if (onAirTimer || panelClosed()) return;
        onAirTimer = setTimeout(function () { onAirTimer = null; try { renderOnAir(); } catch (e) { } }, 60);
    }

    function onAirNow(key) {
        try {
            var ep = ctx().extensionPrompts;
            if (isObject(ep) && isObject(ep[key])) return { text: String(ep[key].value || ''), depth: ep[key].depth, source: 'tavern' };
        } catch (e) { }
        var m = onAirMemo[key];
        return { text: m ? m.text : '', depth: m ? m.depth : null, source: 'memo' };
    }

    /* 盲玩（作者模式关）时线索原文对玩家保密——耳边这一格也不能破这个例 */
    function onAirRows(st) {
        var rows = [];
        var blind = !!(st && st.config && !st.config.author_mode);
        for (var i = 0; i < ONAIR_CHANNELS.length; i++) {
            var now = onAirNow(ONAIR_CHANNELS[i][0]);
            var text = trim(now.text);
            var hidden = blind && ONAIR_CHANNELS[i][0] === INJECT_KEY && !!text;
            // 盲淋同理：这一场还没落下之前，这一格也不剧透
            var rb = st && isObject(st.rain_book) ? st.rain_book : null;
            var rainHidden = ONAIR_CHANNELS[i][0] === INJECT_KEY_RAIN && !!text && !!(rb && rb.blind && !rb.used);
            rows.push({
                name: ONAIR_CHANNELS[i][1], tag: ONAIR_CHANNELS[i][2], depth: now.depth,
                on: !!text, hidden: hidden || rainHidden,
                text: hidden ? ('盲玩模式：台上有一条线索（' + text.length + ' 字），内容保密。想看就打开「作者模式」。')
                    : rainHidden ? ('盲淋：有一场雨贴着（' + text.length + ' 字），落下来你就知道。想先看就取消「盲淋」。') : text
            });
        }
        return rows;
    }

    var onAirCache = null;
    function renderOnAir() {
        if (panelClosed()) return;
        var $host = $('#lcl2_onair');
        if (!$host.length) return;
        var rows = onAirRows(story());
        var html = '', any = false;
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            if (r.on) any = true;
            html += '<div class="lcl2-air' + (r.on ? ' lcl2-air-on' : '') + '">'
                + '<div class="lcl2-clue-head">' + esc(r.name)
                + '<span class="lcl2-badge' + (r.on ? ' lcl2-badge-active' : '') + '">' + (r.on ? '挂着' : '空') + '</span>'
                + '<span class="lcl2-dim">' + esc(r.tag) + (r.depth != null ? ' · 深度 ' + esc(r.depth) : '') + '</span></div>'
                + (r.on ? '<div class="lcl2-air-text' + (r.hidden ? ' lcl2-air-hidden' : '') + '">' + esc(r.text) + '</div>' : '')
                + '</div>';
        }
        if (!any) html = '<div class="lcl2-dim">（此刻演员耳边什么都没挂——它看到的只有角色卡、世界书和正文。）</div>' + html;
        if (html === onAirCache) return;
        onAirCache = html;
        $host.html(html);
    }

    /* ---- 🧾 记账 ----
     * 小萤火自己调模型的两个口（callCompilerApi / callSmallApi）都从这里过一下。
     * 起飞时记一次、记发出去多少字；落地时记收回多少字，失败记一笔失败。
     * 记在这个聊天的账本里。中途换了聊天，落地那一半就不记了——不往别人的账上写。 */
    function tally(role, sys, user, promise) {
        var st = story();
        if (!st) return promise;
        if (!isObject(st.usage)) st.usage = {};
        var u = st.usage[role];
        if (!isObject(u)) u = st.usage[role] = { n: 0, fail: 0, sent: 0, got: 0 };
        u.n += 1;
        u.sent += String(sys || '').length + String(user || '').length;
        var token = chatToken();
        saveStory();
        renderUsageSoon();
        return promise.then(function (reply) {
            if (!chatChangedSince(token)) {
                u.got += (typeof reply === 'string' ? reply : '').length;
                saveStory();
                renderUsageSoon();
            }
            return reply;
        }, function (err) {
            if (!chatChangedSince(token)) { u.fail += 1; saveStory(); renderUsageSoon(); }
            throw err;
        });
    }

    var USAGE_ORDER = ['编译 / 习性单', '调度员', 'God（帷幕）', '切星 / 想步骤', '领航员', 'God（剧情雨）', 'God（崎岖）', 'God（迷雾山雨）', 'God（萤火之罩）', 'God（雾林）'];

    /* 账上的角色名按「走的是哪条连接」定，不按调用处随手传的标签——
     * 同一条连接上的活（比如切星和它的连通性测试）记在同一行。 */
    function usageRole(profileKey, label) {
        if (profileKey === 'act_api') return '切星 / 想步骤';
        if (profileKey === 'api3') return '领航员';
        if (profileKey === 'dome_api') return 'God（萤火之罩）';
        if (profileKey === 'mist_api') return label === '雨' ? 'God（剧情雨）' : (label === '坎' ? 'God（崎岖）' : 'God（迷雾山雨）');
        if (profileKey === 'api2') return label === 'God' ? 'God（帷幕）' : '调度员';
        return '编译 / 习性单';
    }

    function usageRows(st) {
        var rows = [], u = st && isObject(st.usage) ? st.usage : {}, seen = {}, i, k;
        function push(name) {
            var x = u[name];
            if (!isObject(x) || !(x.n > 0)) return;
            seen[name] = 1;
            rows.push({ role: name, n: x.n || 0, fail: x.fail || 0, sent: x.sent || 0, got: x.got || 0 });
        }
        for (i = 0; i < USAGE_ORDER.length; i++) push(USAGE_ORDER[i]);
        for (k in u) if (Object.prototype.hasOwnProperty.call(u, k) && !seen[k]) push(k);
        return rows;
    }

    function kchars(n) { return n >= 1000 ? (Math.round(n / 100) / 10) + ' 千字' : n + ' 字'; }

    var usageTimer = null;
    function renderUsageSoon() {
        if (panelClosed()) return;
        if (usageTimer) return;
        usageTimer = setTimeout(function () { usageTimer = null; try { renderUsage(); } catch (e) { } }, 200);
    }

    function renderUsage() {
        if (panelClosed()) return;
        var $host = $('#lcl2_usage');
        if (!$host.length) return;
        var st = story();
        var rows = usageRows(st);
        $('#lcl2_usage_reset').prop('disabled', !rows.length);
        if (!st) { $host.html('<div class="lcl2-dim">（请先打开一个聊天）</div>'); return; }
        if (!rows.length) { $host.html('<div class="lcl2-dim">（这个聊天里小萤火还没自己调过模型。均匀散落 + 轮钟 + 手写幕本的玩法本来就是零调用。）</div>'); return; }
        var html = '', total = 0, sent = 0, got = 0;
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            total += r.n; sent += r.sent; got += r.got;
            html += '<div class="lcl2-use-row"><span class="lcl2-use-role">' + esc(r.role) + '</span>'
                + '<span class="lcl2-use-n">' + r.n + ' 次' + (r.fail ? '<span class="lcl2-use-fail">（' + r.fail + ' 次失败）</span>' : '') + '</span>'
                + '<span class="lcl2-use-chars">发 ' + kchars(r.sent) + ' · 收 ' + kchars(r.got) + '</span></div>';
        }
        html += '<div class="lcl2-use-row lcl2-use-total"><span class="lcl2-use-role">合计</span><span class="lcl2-use-n">' + total + ' 次</span>'
            + '<span class="lcl2-use-chars">发 ' + kchars(sent) + ' · 收 ' + kchars(got) + '</span></div>';
        $host.html(html);
    }

    /* ---- 删楼 ----
     * 只管两样会丢东西的：线索的轮钟（多走一轮，下一条提前到；演过的那条可能已经退场）、
     * 步骤（删掉一轮重发 = 新的一轮 = 直接换到下一步，这一步等于没演）。
     * 幕本和雾林只是轮数多记一轮，不丢内容，不打扰。 */
    var lastChatLen = null;
    var floorNote = null;
    var floorToastAt = 0;

    function chatLen() {
        try { return (ctx().chat || []).length; } catch (e) { return 0; }
    }
    function rememberChatLen() { lastChatLen = chatLen(); regenAt = 0; }

    /* 酒馆「重新生成」的顺序是：先发 GENERATION_STARTED('regenerate')，紧接着删掉上一条回复并发 MESSAGE_DELETED。
     * 记下重新生成起飞的时刻；紧跟着的那一次删楼算它自己的，不算玩家的。
     * 重新生成时如果最后一楼是玩家的话，酒馆不删楼——所以这个记号要会过期，否则会吞掉下一次真删楼。 */
    var REGEN_WINDOW_MS = 5000;
    var regenAt = 0;
    function noteGenerationStart(type, dryRun) {
        if (!dryRun && type === 'regenerate') regenAt = Date.now();
    }
    function isRegenDelete(startedAt, nowMs) {
        return startedAt > 0 && nowMs - startedAt >= 0 && nowMs - startedAt < REGEN_WINDOW_MS;
    }

    /* 删楼之后有哪几样值得问。veil / step 是布尔；rain / bump / dome 是「会被重来的那一场的名字」或 null——
     * 名字要写到按钮上：让人看得见重来的是哪一场，才判断得了该不该点。
     * 罩开着的时候雨和坎歇着，不问它们。 */
    function floorNoteFor(st) {
        if (!st) return null;
        var sb = st.step_book, rb = st.rain_book, bb = st.bump_book, mb = st.mist_book;
        var domeOpen = isObject(mb) && !!mb.on;
        var out = {
            veil: st.status === 'lit' && st.clock.round > 0,
            step: isObject(sb) && !!sb.on && sb.cursor > 0,
            rain: null, bump: null, dome: null
        };
        var x;
        if (!domeOpen && isObject(rb) && rb.on && (x = redoPeek(rb, 'active', 'used', 'drops'))) out.rain = trim(x.name) || '这一场';
        if (!domeOpen && isObject(bb) && bb.on && (x = redoPeek(bb, 'active', 'used', 'bumps'))) out.bump = trim(x.name) || '这一道';
        if ((x = domeRedoPeek(mb))) out.dome = trim(x.name) || '这一手';
        return (out.veil || out.step || out.rain || out.bump || out.dome || (turnDesk && (turnDesk.manual || turnDesk.recent.length))) ? out : null;
    }

    function onFloorsDeleted() {
        var now = chatLen();
        var gone = (lastChatLen != null && lastChatLen > now) ? (lastChatLen - now) : 0;
        lastChatLen = now;
        if (isRegenDelete(regenAt, Date.now())) { regenAt = 0; return; }   // 重新生成自己删的那一楼
        if (!isOn()) return;
        var what = floorNoteFor(story());
        if (!what) return;
        what.gone = (floorNote ? floorNote.gone : 0) + gone;
        floorNote = what;
        renderFloorNote();
        if (Date.now() - floorToastAt > 4000) {
            floorToastAt = Date.now();
            toast('你删了楼，小萤火的进度没有跟着退。打开面板可以一键退一格。', 'info');
        }
    }

    function clearFloorNote() {
        if (!floorNote) return;
        floorNote = null;
        renderFloorNote();
    }

    function renderFloorNote() {
        if (panelClosed()) return;
        var $n = $('#' + PANEL_ID + ' .lcl2-status-note');
        if (!$n.length) return;
        // 现场可能已经变了（熄灭了、步骤停了）：按此刻能做的事重新算按钮
        var live = floorNote ? floorNoteFor(story()) : null;
        if (floorNote && !live) floorNote = null;
        if (!floorNote) { $n.hide(); return; }
        $n.find('.lcl2-note-text').text('你删了' + (floorNote.gone > 0 ? ' ' + floorNote.gone + ' 楼' : '楼') + '。小萤火的进度不会自己往回走——要退一格吗？');
        $n.find('.lcl2-note-all').toggle(!!(turnDesk && (turnDesk.manual || turnDesk.recent.length)));
        $n.find('.lcl2-note-veil').toggle(!!(floorNote.veil && live.veil));
        $n.find('.lcl2-note-step').toggle(!!(floorNote.step && live.step));
        // 名字用此刻的（live）：提示挂着的这段时间里，台上那一场可能已经换了
        $n.find('.lcl2-note-rain').text('雨：重下「' + (live.rain || '') + '」').toggle(!!(floorNote.rain && live.rain));
        $n.find('.lcl2-note-bump').text('坎：重立「' + (live.bump || '') + '」').toggle(!!(floorNote.bump && live.bump));
        $n.find('.lcl2-note-dome').text('罩：重落「' + (live.dome || '') + '」').toggle(!!(floorNote.dome && live.dome));
        $n.show();
    }

    /* ---- 🎬 接着想下一段 ----
     * 一段步骤走完自动撤下，想接着玩得把「想玩什么」重新填一遍。
     * 这里替玩家写好那一句：接着哪段戏、哪些步骤已经演过别重演、从现场往下长。
     * 以「【续】」开头，好认，也防止一续再续时把自己套进自己里。 */
    var CONTINUE_MARK = '【续】';
    function isContinueWish(wish) { return String(wish || '').indexOf(CONTINUE_MARK) === 0; }

    function stepContinueWish(sb) {
        var base = trim(sb.wish_base) || (isContinueWish(sb.wish) ? '' : trim(sb.wish));
        var names = [];
        for (var i = 0; i < sb.steps.length; i++) if (trim(sb.steps[i].name)) names.push(trim(sb.steps[i].name));
        var parts = [CONTINUE_MARK + '接着' + (base ? '「' + base.slice(0, 200) + '」这段戏' : '上一段戏') + '往下走。'];
        if (names.length) parts.push('上一段已经演完，别重演：' + names.join(' → ') + '。');
        parts.push('新的步骤从现场此刻长出来，继续朝当前这一幕的走向推进；上一段留下的事可以有后果，但不要把它再演一遍。');
        return parts.join('');
    }

    /* 幕后 · 本轮排演
     * 只走同步的「发言」半轮。回复落地的规划、计费与网络请求不在这条路径。
     * 排演用独立的账本、设置和八个注入口。没有保存函数，不连接页面。 */
    function advanceRound(st) {
        function run(fn, label) {
            try { fn(); } catch (e) {
                if (rehearsal) throw e;
                log('✗ ' + label + '异常：' + (e && e.message));
            }
        }
        if (st.status === 'lit') run(onUserMessage, '运行');
        if (st.act_book && st.act_book.locked) run(actOnUserMessage, '星灯');
        if (st.step_book && st.step_book.on) run(stepOnUserMessage, '步骤');
        if (st.mist_book && st.mist_book.on) run(mistOnUserMessage, '萤火之罩');
        if (st.rain_book && st.rain_book.on) run(rainOnUserMessage, '剧情雨');
        if (st.bump_book && st.bump_book.on) run(bumpOnUserMessage, '崎岖');   // 雨先落，坎让路
    }

    function turnFields(src, keys) {
        var out = {};
        keys.split(' ').forEach(function (k) { out[k] = src[k]; });
        return out;
    }

    // 账本里只有普通对象、数组和标量。只复制可变的层，长字符串沿用原值。
    // 不串行化整本雨迹、坎迹和足迹，也不能像通用 clone 那样出错就返回原件。
    function turnCopy(value) {
        if (!value || typeof value !== 'object') return value;
        if (isArray(value)) return value.map(turnCopy);
        var out = {};
        Object.keys(value).forEach(function (key) {
            if (key !== '__proto__') out[key] = turnCopy(value[key]);
        });
        return out;
    }

    function trialStory(st) {
        var s = turnFields(st, 'v status config hidden_secret banned_words protected_words clues clock reveal_at');
        var ab = st.act_book, sb = st.step_book, mb = st.mist_book, rb = st.rain_book, bb = st.bump_book;
        if (ab && ab.locked) s.act_book = turnFields(ab, 'v locked s_round current_idx act_entered_round finished default_rounds pilot pilot_min pilot_verdict acts brief_left');
        if (sb && sb.on) s.step_book = turnFields(sb, 'v on cursor s_round used served steps per_step');
        if (mb && mb.on) {
            s.mist_book = turnFields(mb, 'v on s_round current_idx entered_round scenes planned event event_used');
            if (mb.casefile) s.mist_book.casefile = { truth: mb.casefile.truth };
        }
        if (rb && rb.on) s.rain_book = turnFields(rb, 'v on s_round planned active used blind');
        if (bb && bb.on) s.bump_book = turnFields(bb, 'v on s_round planned active used');
        // 排演失败绝不退回原对象。只在点按钮时复制，聊天、日志、角色卡、世界书都不复制。
        return turnCopy(s);
    }

    function previewRound() {
        var live = ctx(), st = live.chatMetadata && live.chatMetadata[EXT_NAME];
        if (!st) throw new Error('先打开一个聊天。');
        if (!isOn()) throw new Error('总闸关着，下一条不会推进。');
        var sim = trialStory(st), air = {}, before = {};
        var cfg = turnFields(settings(), 'enabled depth ctx_strip ctx_prefer prompt_presets');
        var fake = {
            chat: live.chat, chatMetadata: {}, extensionSettings: {}, extensionPrompts: air,
            setExtensionPrompt: function (key, text, role, depth) { air[key] = { value: text, depth: depth }; }
        };
        fake.chatMetadata[EXT_NAME] = sim;
        fake.extensionSettings[EXT_NAME] = turnCopy(cfg);
        ONAIR_CHANNELS.forEach(function (ch) {
            var now = onAirNow(ch[0]);
            before[ch[0]] = now;
            air[ch[0]] = { value: now.text, depth: now.depth };
        });
        var rows, blocked;
        try {
            rehearsal = fake;
            advanceRound(sim);
            rows = onAirRows(sim);
            blocked = !!fake.blocked;
        } finally { rehearsal = null; }

        var changes = [], close = 0;
        rows.forEach(function (row, i) {
            var k = ONAIR_CHANNELS[i][0], old = before[k], wasOn = !!trim(old.text);
            if (!wasOn && !row.on) return;
            var state = !row.on ? '撤下' : !wasOn ? '新挂' :
                old.text === air[k].value && old.depth === row.depth ? '保留' : '换新';
            if (row.on && row.depth === 0) close++;
            // 不展示撤下的原文。须知和主动揭底只报状态，盲玩沿用耳边的遮挡。
            var privateText = k === INJECT_KEY_BRIEF || (k === INJECT_KEY && sim.reveal_at) ||
                (k === INJECT_KEY_DOME && sim.mist_book && sim.mist_book.event && sim.mist_book.event.kind === '揭底');
            changes.push({ name: row.name, state: state, depth: row.depth,
                text: !row.on ? '' : privateText ? '私密内容，仅显示状态。' : row.text, hidden: row.hidden || !!privateText });
        });
        return { rows: changes, blocked: blocked, close: close, pending: turnBusy() || turnGenerating };
    }


    /* 回退点只留在当前页面。默认不自动记；只存进度和在场事件。
     * 每个手动点、三个自动点和一个撤销点有独立的副本，永远不写进聊天元数据。 */
    var turnDesk = null;
    var turnGenerating = false;
    var turnPreviewShown = false;

    function turnBusy() {
        return !!(compileState.running || habitsState.running || splitState.running || stepSplitState.running
            || planFlight || pilotFlight || mistFlight || rainFlight || bumpFlight);
    }

    function deskFor(st, create) {
        if (turnDesk && (turnDesk.owner !== st || turnDesk.token !== chatToken())) turnDesk = null;
        if (create && st && !turnDesk) turnDesk = { owner: st, token: chatToken(), auto: false, manual: null, recent: [], undo: null };
        return turnDesk;
    }

    function turnPoint(st) {
        var ab = st.act_book, sb = st.step_book, mb = st.mist_book, rb = st.rain_book, bb = st.bump_book;
        var data = {}, shape = {}, labels = [];
        function ids(rows) { return rows.map(function (row) { return row.id; }); }
        if (st.status === 'lit' || st.status === 'finished') {
            var supervise = st.config.run_mode === 'supervise';
            shape.veil = [st.clock.lit_at, st.reveal_at, st.config.run_mode, st.config.order_mode, supervise ? null : ids(st.clues)];
            if (st.reveal_at) data.liveReveal = shape.reveal = onAirNow(INJECT_KEY).text === revealText(st);
            data.status = st.status;
            data.clock = turnFields(st.clock, 'round next_due last_fire cursor active_id planned hold_streak');
            data.clues = st.clues.map(function (c) {
                // 普通线索只记进度，保留作者改过的原文。监督生成的临时指示跟着当轮进退。
                return turnFields(c, 'id used dropped blocked delivered_count fired_round' + (supervise ? ' text' : ''));
            });
            labels.push('线索 ' + st.clock.round + ' 轮');
        }
        if (ab && ab.locked) {
            shape.act = ids(ab.acts);
            data.act_book = turnFields(ab, 's_round current_idx act_entered_round finished pilot_verdict brief_left');
            if (ab.brief_left > 0) data.briefHash = simpleHash(ab.brief);
            labels.push(ab.current_idx < 0 ? '开幕前' : '第 ' + (ab.current_idx + 1) + ' 幕');
        }
        if (sb && (sb.on || sb.finished)) {
            shape.step = ids(sb.steps);
            data.step_book = turnFields(sb, 'on cursor served used s_round finished');
            data.fired = sb.steps.map(function (step) { return step.fired_round; });
            labels.push(sb.finished ? '步骤已完' : '第 ' + (sb.cursor + 1) + ' 步');
        }
        if (mb && mb.on) {
            shape.dome = [mb.casefile && mb.casefile.made_round, !!mb.case_revealed];
            data.mist_book = turnFields(mb, 's_round current_idx entered_round asked_round planned scenes event event_used events');
            labels.push('罩 ' + mb.s_round + ' 轮');
        }
        if (rb && rb.on) {
            shape.rain = rb.epoch;
            data.rain_book = turnFields(rb, 's_round last_round asked_round last_roll planned active used drops');
            labels.push('雨 ' + rb.s_round + ' 轮');
        }
        if (bb && bb.on) {
            shape.bump = bb.epoch;
            data.bump_book = turnFields(bb, 's_round look_round asked_round last_look planned active used bumps');
            labels.push('坎 ' + bb.s_round + ' 轮');
        }
        if (!labels.length) return null;
        var t = new Date();
        function two(n) { return ('0' + n).slice(-2); }
        return { stamp: JSON.stringify(shape), data: turnCopy(data),
            label: two(t.getHours()) + ':' + two(t.getMinutes()) + ':' + two(t.getSeconds()) + ' · ' + labels.join(' · ') };
    }

    function beforeTurn(st) {
        if (!turnDesk) return;
        var desk = deskFor(st);
        if (!desk) return;
        if (!desk.undo && !desk.auto) return;
        desk.undo = null;
        if (desk.auto && (st.status === 'lit' || (st.act_book && st.act_book.locked) ||
            (st.step_book && st.step_book.on) || (st.mist_book && st.mist_book.on) ||
            (st.rain_book && st.rain_book.on) || (st.bump_book && st.bump_book.on))) {
            var point = turnPoint(st);
            if (point) {
                desk.recent.unshift(point);
                if (desk.recent.length > 3) desk.recent.pop();
            }
        }
        renderTurnDesk();
    }

    function applyTurnPoint(st, data) {
        function put(dest, src) {
            Object.keys(src).forEach(function (k) { dest[k] = src[k]; });
        }
        if (data.clock) {
            st.status = data.status;
            put(st.clock, data.clock);
            if (st.config.run_mode === 'supervise') st.clues = data.clues;
            else data.clues.forEach(function (item, i) {
                var clue = st.clues[i];
                delete clue.blocked; delete clue.dropped; delete clue.fired_round;
                put(clue, item);
            });
        }
        ['act_book', 'step_book', 'mist_book', 'rain_book', 'bump_book'].forEach(function (key) {
            if (data[key]) put(st[key], data[key]);
        });
        if (data.fired) data.fired.forEach(function (round, i) {
            if (round == null) delete st.step_book.steps[i].fired_round;
            else st.step_book.steps[i].fired_round = round;
        });
        // 不调用第一幕的「切聊天」逻辑，它会自动退役已送达的线索。原文重走现行安检。
        if (data.clock) {
            var clue = activeClue(st);
            if (st.status === 'lit' && clue) injectText(clue.text);
            else if (!data.liveReveal) clearInjection();
        }
        if (data.act_book) actOnChatChanged();
        if (data.step_book) stepOnChatChanged();
        if (data.mist_book) mistOnChatChanged();
        if (data.rain_book) rainOnChatChanged();
        if (data.bump_book) bumpOnChatChanged();
    }

    function restoreTurn(key) {
        var st = story(), desk = deskFor(st);
        var point = desk && (key === 'manual' ? desk.manual : key === 'undo' ? desk.undo : desk.recent[Number(key)]);
        if (!point) return toast('当前聊天没有这个回退点。', 'warning');
        if (powerGate()) return;
        if (turnGenerating || turnBusy()) return toast('还在生成或规划，等这一轮结束再回退。', 'warning');
        var now = turnPoint(st), data = turnCopy(point.data);
        if (!now || now.stamp !== point.stamp || (data.briefHash && data.briefHash !== simpleHash(st.act_book.brief))) {
            return toast('玩法、剧本结构或揭底状态已变，旧进度无法安全套用。请重新留点。', 'warning');
        }
        var undo = key === 'undo';
        if (!window.confirm((undo ? '撤销刚才的回退？' : '小萤火整局回到这里？') + '\n' + point.label +
            '\n\n只恢复插件进度和当时的事件。聊天原文、底牌、设置、日志和用量保留。' +
            (data.briefHash ? '\n会重新挂上当时的随身须知。' : ''))) return;
        if (deskFor(story()) !== desk || turnBusy() || turnGenerating || !isOn()) return;
        try {
            applyTurnPoint(st, data);
        } catch (e) {
            applyTurnPoint(st, now.data);
            saveStory();
            return toast('恢复失败，已放回原进度。', 'error');
        }
        if (undo) {
            desk.undo = null;
            desk.recent = desk.auto ? point.recent : [];
        } else {
            now.recent = desk.recent;
            desk.undo = now;
            desk.recent = [];
        }
        clearUndo();
        clearFloorNote();
        sysLog((undo ? '撤销回退，回到 ' : '整局回退到 ') + point.label + '。');
        renderPanel();
        toast(undo ? '已撤销回退' : '已回退，聊天原文保留。下一次发言前可以撤销。', 'success');
    }

    function clearTurnPreview() {
        if (!turnPreviewShown || rehearsal) return;
        turnPreviewShown = false;
        $('#lcl2_trial_result').empty();
    }

    function showTurnPreview() {
        clearTurnPreview();
        var report;
        try { report = previewRound(); }
        catch (e) { return toast('排演未完成。' + (e.message || e), 'warning'); }
        var html = '<div class="lcl2-turn-lead">现在发言，下一条回复会用到什么？</div>';
        if (report.pending) html += '<div class="lcl2-turn-note">还在生成或规划。这里先按已知内容排演，结束后可以再看一次。</div>';
        if (report.blocked) html += '<div class="lcl2-turn-note">有内容未通过安检，已从本次排演中排除。</div>';
        if (report.close > 1) html += '<div class="lcl2-turn-note">有 ' + report.close + ' 条贴耳指示同时生效，可以看看它们会不会抢戏。</div>';
        if (!report.rows.length) html += '<div class="lcl2-dim">这一轮没有挂给演员的内容。</div>';
        report.rows.forEach(function (r) {
            var badge = '<span class="lcl2-badge' + (r.state === '新挂' || r.state === '换新' ? ' lcl2-badge-active' : '') + '">' + r.state + '</span>';
            var head = badge + ' ' + esc(r.name) + (r.text && r.depth != null ? ' <span class="lcl2-sm lcl2-dim">深度 ' + esc(r.depth) + '</span>' : '');
            if (r.text && !r.hidden) html += '<details class="lcl2-turn-row"><summary>' + head + '</summary><div class="lcl2-air-text">' + esc(r.text) + '</div></details>';
            else html += '<div class="lcl2-turn-row">' + head + (r.text ? '<div class="lcl2-sm lcl2-dim">' + esc(r.text) + '</div>' : '') + '</div>';
        });
        $('#lcl2_trial_result').html(html);
        turnPreviewShown = true;
    }

    function renderTurnDesk() {
        if (panelClosed()) return;
        var tools = document.getElementById('lcl2_turn_tools');
        if (!tools || !tools.open) return;
        var meta = ctx().chatMetadata, desk = deskFor(meta && meta[EXT_NAME]), html = '';
        function add(point, key, label) {
            if (point) html += '<div class="lcl2-turn-point"><span><b>' + label + '</b><br>' + esc(point.label) + '</span>' +
                '<button type="button" class="menu_button lcl2-manual" data-turn-point="' + key + '">' + (key === 'undo' ? '撤销回退' : '回到这里') + '</button></div>';
        }
        if (desk) {
            add(desk.undo, 'undo', '刚才的进度');
            add(desk.manual, 'manual', '手动留点');
            desk.recent.forEach(function (point, i) { add(point, i, ['上次发言前', '两轮前', '三轮前'][i]); });
        }
        $('#lcl2_turn_auto').prop('checked', !!(desk && desk.auto));
        $('#lcl2_turn_keep').text(desk && desk.manual ? '重新记住此刻' : '记住此刻');
        $('#lcl2_turn_points').html(html || '<div class="lcl2-sm lcl2-dim">还没留点。想试另一条路，先记住此刻。</div>');
    }

    function bindTurnTools($root) {
        document.getElementById('lcl2_turn_tools').addEventListener('toggle', function () {
            if (this.open) renderTurnDesk();
            else clearTurnPreview();
        });
        $root.on('click', '#lcl2_turn_preview', showTurnPreview);
        $root.on('click', '#lcl2_turn_keep', function () {
            var st = story();
            if (!st) return toast('请先打开聊天。', 'warning');
            if (powerGate()) return;
            if (turnBusy() || turnGenerating) return toast('等生成和规划结束后再留点。', 'warning');
            var desk = deskFor(st, true), point = turnPoint(st);
            if (!point) return toast('还没有运行中的剧情，先开启一个玩法。', 'info');
            if (desk.manual && !window.confirm('用此刻的进度替换上次手动留的点？')) return;
            desk.manual = point;
            renderTurnDesk();
        });
        $root.on('change', '#lcl2_turn_auto', function () {
            var desk = deskFor(story(), true);
            if (!desk) { this.checked = false; return toast('先打开聊天。', 'warning'); }
            desk.auto = !!this.checked;
            if (!desk.auto) { desk.recent = []; if (desk.undo) desk.undo.recent = []; }
            renderTurnDesk();
        });
        $root.on('click', '[data-turn-point]', function () { restoreTurn(this.getAttribute('data-turn-point')); });
        $root.on('click', '.lcl2-note-all', function () {
            jumpToSec('all.turn');
            renderTurnDesk();
        });
    }

    function bindBackstageEvents($root) {
        $root.on('click', '#lcl2_usage_reset', function () {
            var st = story();
            if (!st) return;
            if (!window.confirm('把这个聊天的调用记录清零？')) return;
            st.usage = {};
            saveStory();
            renderUsage();
        });

        $root.on('click', '.lcl2-note-veil', function () { rewindOneRound(); renderFloorNoteAfter('veil'); });
        $root.on('click', '.lcl2-note-step', function () { stepBack(); renderFloorNoteAfter('step'); });
        $root.on('click', '.lcl2-note-x', clearFloorNote);
        function renderFloorNoteAfter(which) {
            if (!floorNote) return;
            floorNote[which] = false;          // 这一样退过了，按钮收起
            if (!floorNote.veil && !floorNote.step && !floorNote.rain && !floorNote.bump && !floorNote.dome) floorNote = null;
            renderFloorNote();
        }

        $root.on('click', '#lcl2_step_more', function () {
            var sb = stepBook();
            if (!sb) return toast('请先打开一个聊天', 'warning');
            if (sb.on) return toast('步骤还在推进，走完再接着想', 'warning');
            if (!sb.steps.length) return;
            if (!trim(sb.wish_base) && !isContinueWish(sb.wish)) sb.wish_base = sb.wish;
            sb.wish = stepContinueWish(sb);
            sb.link = 'follow';
            sb.want = clamp(parseInt($('#lcl2_step_want').val(), 10) || STEP_DEFAULT_N, STEP_MIN, STEP_MAX);
            $('#lcl2_step_wish').val(sb.wish);
            $('input[name=lcl2_step_link][value=follow]').prop('checked', true);
            saveStory();
            readFormIntoSettings();
            $('#lcl2_step_think').prop('open', true);   // 让人看得见它在想
            stepSplit().catch(function () { });
        });

        $root.on('click', '#lcl2_board_copy', function () {
            var st = story();
            if (!st) return toast('请先打开一个聊天', 'warning');
            var ab = actBook(), sb = stepBook(), mb = mistBook(), rb = rainBook();
            var wantVeil = $('#lcl2_move_veil').prop('checked') && (trim(st.hidden_secret) || st.clues.length || st.protected_words.length);
            var wantAct = $('#lcl2_move_act').prop('checked') && ab && (ab.acts.length || (sb && sb.steps.length));
            var third = $('#lcl2_move_mist').prop('checked');
            var wantForest = third && mb && trim(mb.premise);
            var wantRain = third && rb && (rainPicks(rb).length || trim(rb.taste));
            var wantMist = wantForest || wantRain;
            if (!wantVeil && !wantAct && !wantMist) return toast('勾上的这几样在这个聊天里都还是空的，没东西可搬', 'warning');
            var text = packBoard(wantAct ? ab : null, wantAct ? sb : null, wantVeil ? st : null, wantForest ? mb : null, wantRain ? rb : null);
            var what = [];
            if (wantVeil) what.push('第一幕');
            if (wantAct) what.push('第二幕');
            if (wantMist) what.push('第三幕');
            copyText(text).then(function () {
                toast('已复制' + what.join('、') + '。去另一个聊天的「幕后 · 搬家」粘进来点「导入」', 'success');
            }, function () {
                // 盲玩的人把线索原文摊在框里就破功了：复制不了就直说，不往框里倒
                if (wantVeil && !st.config.author_mode) return toast('这个浏览器不让自动复制。盲玩模式下不把线索原文摆到框里——要搬第一幕，先开「作者模式」', 'warning');
                $('#lcl2_board_text').val(text);
                toast('这个浏览器不让自动复制——内容已放进下面的框里，全选复制带走', 'warning');
            });
        });
        $root.on('click', '#lcl2_board_import', function () {
            var text = String($('#lcl2_board_text').val() || '');
            if (!trim(text)) return toast('先把复制的那一段粘进框里', 'warning');
            var board;
            try { board = unpackBoard(text); } catch (e) { return toast(e.message, 'error'); }
            var st = story(), ab = actBook(), sb = stepBook(), mb = mistBook();
            if (!st || !ab || !sb || !mb) return toast('请先打开一个聊天', 'warning');
            var over = [];
            if (board.veil && (trim(st.hidden_secret) || st.clues.length || st.protected_words.length)) over.push('第一幕现有的秘密和 ' + st.clues.length + ' 条线索');
            if (board.acts.length && ab.acts.length) over.push('现有的 ' + ab.acts.length + ' 幕');
            if (board.steps.length && sb.steps.length) over.push('现有的 ' + sb.steps.length + ' 步');
            if (board.mist && trim(mb.premise)) over.push('第三幕现有的世界底稿');
            var rb0 = board.rain ? rainBook() : null;
            if (rb0 && (rainPicks(rb0).length || trim(rb0.taste))) over.push('第三幕现有的雨的口味');
            if (over.length && !window.confirm('导入会覆盖：\n· ' + over.join('\n· ') + '\n\n确定？')) return;
            if (importBoard(board)) {
                $('#lcl2_board_text').val('');
                if (board.veil && isOn()) regateOnAir();
                else renderPanel();
            }
        });
    }

    /* ================================================================
     * 8e. 随手（v3.19）
     *
     * 四件让日子好过一点的事：删楼提示跟上雨、坎和罩；开局默认；
     * 快捷命令；诊断包。仍然不新增注入通道，不改任何一条流水线——
     * 「重来一次」只是把已有的 used 记号拨回去，走的还是原来那条路。
     * ================================================================ */

    /* ---- 占一个回复位的三样（雨 / 坎 / 罩里那一手）：重来一次 ----
     * 它们都是「贴上 → 随回复落下 → 你再发言才退场记账」。删掉那一轮重发，
     * 账上记着「落过」，正文里却已经没有这件事——God 下一次还会接着发酵它。
     * 重来一次分两种：
     *   台上那场已经随被删的回复落过 → 当它没落过，原地再落一次；
     *   台上空着 → 把最近记进账的那一场请回台上。
     * peek 只看不动（给提示上的按钮起名字用），slot 真的动手。 */
    function redoPeek(book, aKey, uKey, lKey) {
        if (!isObject(book)) return null;
        if (book[aKey]) return book[uKey] ? book[aKey] : null;   // 台上那场还没落过：没什么可重来的
        var list = book[lKey];
        return (isArray(list) && list.length) ? list[list.length - 1] : null;
    }

    function redoSlot(book, aKey, uKey, lKey) {
        var item = redoPeek(book, aKey, uKey, lKey);
        if (!item) return null;
        if (!book[aKey]) { book[lKey].pop(); book[aKey] = item; }
        book[uKey] = false;
        return item;
    }

    function rainRedo() {
        if (powerGate()) return;
        var rb = rainBook();
        if (!rb || !rb.on) return toast('雨没在下', 'info');
        if (domeOn()) return toast('萤火之罩开着，雨歇着', 'info');
        var d = redoSlot(rb, 'active', 'used', 'drops');
        if (!d) return toast('没有可以重下的那一场', 'info');
        rainInjectActive();
        rainLog('第 ' + rb.s_round + ' 轮：🌧「' + d.name + '」重下一次——它落下的那一轮被删了，会随下一条回复再落。');
        saveStory();
        renderRainPanel(true);
    }

    function bumpRedo() {
        if (powerGate()) return;
        var bb = bumpBook();
        if (!bb || !bb.on) return toast('现在走的是平路', 'info');
        if (domeOn()) return toast('萤火之罩开着，坎歇着', 'info');
        var b = redoSlot(bb, 'active', 'used', 'bumps');
        if (!b) return toast('没有可以重立的那一道', 'info');
        bumpInjectActive();
        bumpLog('第 ' + bb.s_round + ' 轮：⛰️「' + b.name + '」重立一次——它立着的那一轮被删了，会随下一条回复再立。');
        saveStory();
        renderBumpPanel(true);
    }

    /* 罩里那一手多一道规矩：上一手若是在上一处落的，换了地方就不请回来 */
    function domeRedoPeek(mb) {
        if (!isObject(mb) || !mb.on) return null;
        var ev = redoPeek(mb, 'event', 'event_used', 'events');
        if (!ev) return null;
        if (mb.event) return ev;
        var cur = (isArray(mb.scenes) && mb.current_idx >= 0) ? mb.scenes[mb.current_idx] : null;
        return (cur && ev.scene === cur.name) ? ev : null;
    }

    function domeRedo() {
        if (powerGate()) return;
        var mb = mistBook();
        if (!mb || !mb.on) return toast('罩没开着', 'info');
        if (!domeRedoPeek(mb)) return toast('没有可以重落的那一手', 'info');
        var ev = redoSlot(mb, 'event', 'event_used', 'events');
        domeInjectEvent();
        mistLog('第 ' + mb.s_round + ' 轮：〔' + ev.kind + '〕「' + ev.name + '」重落一次——它落下的那一轮被删了，会随下一条回复再落。');
        saveStory();
        renderMistPanel(true);
    }

    /* ---- 开局默认 ----
     * 雨的口味、崎岖度、各种间隔都是每个聊天自己记的，新开一个聊天要重勾一遍。
     * 「存成默认」只存旋钮，不存内容：秘密、大纲、底稿、你写给 God 的话一个字不带。
     * 新聊天的账本第一次被创建时套上去；已经有账本的聊天不会被悄悄改掉。 */
    var DEFAULT_PARTS = [
        ['veil', '帷幕沙漏', ['run_mode', 'kind', 'order_mode', 'intensity', 'interval', 'total_rounds', 'clue_count', 'author_mode']],
        ['act', '星星点灯', ['pilot', 'default_rounds', 'pilot_min']],
        ['step', '剧情步骤', ['want', 'per_step', 'link']],
        ['rain', '剧情雨', ['tones', 'every', 'blind', 'dice']],
        ['bump', '崎岖', ['level', 'every']],
        ['dome', '萤火之罩', ['interval', 'case_on']]
    ];

    function defaultFields(part) {
        for (var i = 0; i < DEFAULT_PARTS.length; i++) if (DEFAULT_PARTS[i][0] === part) return DEFAULT_PARTS[i][2];
        return [];
    }

    /* 值只认三种：数字、布尔、字符串，外加「字符串数组」（雨的口味签）。别的一律不收。 */
    function cleanDefaultValue(v) {
        if (typeof v === 'number' && isFinite(v)) return v;
        if (typeof v === 'boolean' || typeof v === 'string') return v;
        if (isArray(v)) {
            var out = [];
            for (var i = 0; i < v.length && out.length < 80; i++) if (typeof v[i] === 'string') out.push(v[i]);
            return out;
        }
        return undefined;
    }

    function pickDefaults(part, src) {
        var out = {}, f = defaultFields(part), any = false;
        if (!isObject(src)) return null;
        for (var i = 0; i < f.length; i++) {
            var v = cleanDefaultValue(src[f[i]]);
            if (v !== undefined) { out[f[i]] = v; any = true; }
        }
        return any ? out : null;
    }

    /* 从一个聊天的账本里抽出旋钮 */
    function defaultsFrom(st) {
        if (!st) return null;
        var d = {}, any = false;
        var src = { veil: st.config, act: st.act_book, step: st.step_book, rain: st.rain_book, bump: st.bump_book, dome: st.mist_book };
        for (var i = 0; i < DEFAULT_PARTS.length; i++) {
            var p = pickDefaults(DEFAULT_PARTS[i][0], src[DEFAULT_PARTS[i][0]]);
            if (p) { d[DEFAULT_PARTS[i][0]] = p; any = true; }
        }
        return any ? d : null;
    }

    /* 把存着的旋钮拨到一本账上。只在类型对得上的时候才写——
     * 设置是能被别的东西改坏的，一个错类型的值不该弄坏一本新账本。返回写了几项。 */
    function applyDefaultsTo(part, target, defaults) {
        if (!isObject(target) || !isObject(defaults) || !isObject(defaults[part])) return 0;
        var f = defaultFields(part), n = 0, src = defaults[part];
        for (var i = 0; i < f.length; i++) {
            var v = cleanDefaultValue(src[f[i]]);
            if (v === undefined) continue;
            var cur = target[f[i]];
            var same = isArray(cur) ? isArray(v) : (!isArray(v) && typeof cur === typeof v);
            if (!same) continue;
            target[f[i]] = isArray(v) ? v.slice(0) : v;
            n++;
        }
        return n;
    }

    /* 账本刚创建时调用：有默认就套上 */
    function seedDefaults(part, target) {
        try {
            var d = settings().defaults;
            if (isObject(d)) applyDefaultsTo(part, target, d);
        } catch (e) { }
    }

    var DEFAULT_WORDS = {
        run_mode: { uniform: '均匀散落', smart: '智能调度', supervise: 'AI 监督' },
        kind: { secret: '藏一个秘密', 'case': '查一桩案子' },
        order_mode: { sequential: '按编译顺序', tiered: '分层洗牌', random: '纯随机' },
        intensity: { gentle: '轻柔', standard: '标准', clear: '清晰' },
        pilot: { pilot: '领航员翻页', clock: '轮钟翻页' },
        link: { follow: '接着现场', fresh: '另起一段' },
        level: { gentle: '缓坡', standard: '山路', steep: '绝壁' }
    };
    function word(field, v) { return (DEFAULT_WORDS[field] && DEFAULT_WORDS[field][v]) || String(v); }

    /* 存着什么，用人话念出来 */
    function defaultsSummary(d) {
        var lines = [], p;
        if (!isObject(d)) return lines;
        if ((p = d.veil)) lines.push('帷幕沙漏：' + [word('kind', p.kind), word('run_mode', p.run_mode), '每 ' + p.interval + ' 轮一条', '共 ' + p.total_rounds + ' 轮', '力度' + word('intensity', p.intensity), p.author_mode ? '作者模式' : '盲玩'].join(' · '));
        if ((p = d.act)) lines.push('星星点灯：' + [word('pilot', p.pilot), '每幕 ' + p.default_rounds + ' 轮' + (p.pilot === 'pilot' ? '封顶' : '')].join(' · '));
        if ((p = d.step)) lines.push('剧情步骤：' + ['切成 ' + p.want + ' 步', '每步 ' + p.per_step + ' 轮', word('link', p.link)].join(' · '));
        if ((p = d.rain)) lines.push('剧情雨：' + ['每 ' + p.every + ' 轮一场', (isArray(p.tones) && p.tones.length) ? ('勾了 ' + p.tones.length + ' 个口味签') : '口味随 God', p.dice ? '掷骰子定调子' : '', p.blind ? '盲淋' : ''].filter(function (x) { return !!x; }).join(' · '));
        if ((p = d.bump)) lines.push('崎岖：' + [word('level', p.level), '每 ' + p.every + ' 轮看一眼'].join(' · '));
        if ((p = d.dome)) lines.push('萤火之罩：' + ['每 ' + p.interval + ' 轮看一眼', p.case_on ? '藏一桩案子' : ''].filter(function (x) { return !!x; }).join(' · '));
        return lines;
    }

    /* 「套到这个聊天」：正跑着的那几样不碰——跑到一半换间隔换模式，账就对不上了 */
    function defaultsBusy(st) {
        var busy = {};
        if (!st) return busy;
        if (st.status === 'lit') busy.veil = 1;
        if (isObject(st.act_book) && st.act_book.locked) busy.act = 1;
        if (isObject(st.step_book) && st.step_book.on) busy.step = 1;
        if (isObject(st.rain_book) && st.rain_book.on) busy.rain = 1;
        if (isObject(st.bump_book) && st.bump_book.on) busy.bump = 1;
        if (isObject(st.mist_book) && st.mist_book.on) busy.dome = 1;
        return busy;
    }

    function renderDefaults() {
        var $host = $('#lcl2_defaults_state');
        if (!$host.length) return;
        var d = settings().defaults;
        var lines = defaultsSummary(d);
        $('#lcl2_defaults_clear, #lcl2_defaults_apply').prop('disabled', !lines.length);
        $('#lcl2_defaults_save').prop('disabled', !story());
        if (!lines.length) { $host.html('<div class="lcl2-dim">（还没存过。新聊天用的是小萤火出厂的配置。）</div>'); return; }
        var html = '<div class="lcl2-dim">新聊天会这样开局：</div>';
        for (var i = 0; i < lines.length; i++) html += '<div class="lcl2-def-line">' + esc(lines[i]) + '</div>';
        $host.html(html);
    }

    /* ---- 快捷命令 ----
     * 玩的时候最常点的那几下，以前得打开面板翻到那一页才点得到。
     * 做成酒馆命令，就能绑到 Quick Reply 上——手机上一点就行。
     * 每条命令做的事和面板上那颗按钮一模一样（走的是同一个函数），该拦的照样拦。 */
    /* 每行：命令名、说明、做的事、装成按钮时的短名、默认装不装（1 = 玩的时候最常点的那几颗） */
    var LC_COMMANDS = [
        ['lc-panel', '打开 / 关上小萤火面板', function () { togglePanel(); }, '面板', 1],
        ['lc-light', '帷幕沙漏：再来一束光（立即投放下一条线索）', function () { manualDispatch(null); }, '束光', 0],
        ['lc-act-next', '星星点灯：推进下一幕', function () { actNext(); }, '下一幕', 0],
        ['lc-step-next', '剧情步骤：下一步', function () { stepNext(); }, '下一步', 1],
        ['lc-step-back', '剧情步骤：上一步', function () { stepBack(); }, '上一步', 0],
        ['lc-rain', '剧情雨：现在下一场', function () { rainNow(); }, '下雨', 1],
        ['lc-rain-skip', '剧情雨：这一场不要', function () { rainSkip(); }, '不要这场', 0],
        ['lc-bump', '崎岖：现在来一道', function () { bumpNow(); }, '加坎', 1],
        ['lc-bump-skip', '崎岖：这一道不要', function () { bumpSkip(); }, '不要这坎', 0],
        ['lc-dome', '萤火之罩：God 落一手', function () { domeAct(); }, '落一手', 1],
        ['lc-dome-next', '萤火之罩：换一处', function () { mistNext(); }, '换一处', 0],
        ['lc-dome-skip', '萤火之罩：这一手不要', function () { domeSkipEvent(); }, '不要这手', 0],
        ['lc-brief', '随身须知：带进下一轮', function () { fireBrief(); }, '须知', 0],
        ['lc-brief-off', '随身须知：立刻撤下', function () { clearBrief(); }, '撤须知', 0]
    ];
    var slashReady = false;

    function registerSlashCommands() {
        var c;
        try { c = ctx(); } catch (e) { return; }
        var n = 0;
        if (typeof c.registerSlashCommand === 'function') {
            for (var i = 0; i < LC_COMMANDS.length; i++) {
                try {
                    (function (cmd) {
                        c.registerSlashCommand(cmd[0], function () {
                            try { cmd[2](); } catch (e) { toast('/' + cmd[0] + ' 没跑成：' + (e && e.message || e), 'error'); }
                            return '';
                        }, [], '— 小萤火 · ' + cmd[1], true, true);
                    }(LC_COMMANDS[i]));
                    n++;
                } catch (e) { }
            }
        }
        slashReady = n > 0;
        if (slashReady) log('已注册 ' + n + ' 条快捷命令（/lc-…），可绑 Quick Reply。清单在面板「幕后 · 快捷命令」。');
        else log('这个酒馆版本没有可用的命令注册口，请用面板上的按钮。');
        try { renderCmds(); } catch (e) { }
    }

    function renderCmds() {
        var $host = $('#lcl2_cmds');
        if (!$host.length) return;
        var picks = qrPicks(uiPrefs());
        var html = slashReady ? '' : '<div class="lcl2-dim">（这个酒馆版本没注册上命令，下面这些暂时用不了。）</div>';
        for (var i = 0; i < LC_COMMANDS.length; i++) {
            var name = LC_COMMANDS[i][0];
            html += '<label class="lcl2-cmd"><input type="checkbox" data-pick="' + name + '"' + (picks.indexOf(name) >= 0 ? ' checked' : '') + '>'
                + '<span class="lcl2-cmd-b">' + esc(LC_COMMANDS[i][3]) + '</span>'
                + '<span class="lcl2-code" role="button" data-cmd="/' + name + '" title="点一下复制这条命令">/' + name + '</span>'
                + '<span class="lcl2-cmd-d">' + esc(LC_COMMANDS[i][1]) + '</span></label>';
        }
        $host.html(html);
    }

    /* ---- 装成按钮 ----
     * 命令要绑到酒馆的「快速回复」上才是按钮，那一套设置对没用过的人是道坎：
     * 开总开关、建集合、加进全局、一条条填标签和命令。
     * 酒馆给扩展留了 quickReplyApi，这里替玩家把后三步做完：建一个叫「小萤火」的快速回复集，
     * 勾了哪几条就装哪几颗，挂进全局。总开关不替玩家动——那是酒馆自己的设置，只在没开时提醒一句。
     * 接口不在（老酒馆 / 快速回复扩展被关了）就指路去导入仓库里的 Luciole-QuickReply.json，那是同一张表生成的。 */
    var QR_SET_NAME = '小萤火';

    /* 勾了哪几条。没存过就用表里的默认；存过的只认表里还有的名字。 */
    function qrPicks(ui) {
        var saved = (ui && isArray(ui.qr)) ? ui.qr : null, out = [];
        for (var i = 0; i < LC_COMMANDS.length; i++) {
            var name = LC_COMMANDS[i][0];
            if (saved ? saved.indexOf(name) >= 0 : !!LC_COMMANDS[i][4]) out.push(name);
        }
        return out;
    }

    function qrButtons(picks) {
        var out = [];
        for (var i = 0; i < LC_COMMANDS.length; i++) {
            if (picks.indexOf(LC_COMMANDS[i][0]) < 0) continue;
            out.push({ label: LC_COMMANDS[i][3], message: '/' + LC_COMMANDS[i][0], title: '小萤火 · ' + LC_COMMANDS[i][1] });
        }
        return out;
    }

    /* 酒馆「快速回复集」的文件格式（version 2）。十四条都在里面，没勾的标成隐藏——
     * 导入以后想多要哪颗，在酒馆的编辑界面里取消隐藏就行，不用再找命令。 */
    function qrSetFile(picks) {
        var list = [];
        for (var i = 0; i < LC_COMMANDS.length; i++) {
            list.push({
                id: i + 1, icon: '', showLabel: false,
                label: LC_COMMANDS[i][3], title: '小萤火 · ' + LC_COMMANDS[i][1], message: '/' + LC_COMMANDS[i][0],
                contextList: [], preventAutoExecute: true, isHidden: picks.indexOf(LC_COMMANDS[i][0]) < 0,
                executeOnStartup: false, executeOnUser: false, executeOnAi: false, executeOnChatChange: false,
                executeOnGroupMemberDraft: false, executeOnNewChat: false, executeBeforeGeneration: false, automationId: ''
            });
        }
        return {
            version: 2, name: QR_SET_NAME, disableSend: false, placeBeforeInput: false, injectInput: false,
            color: 'transparent', onlyBorderColor: false, qrList: list, idIndex: list.length
        };
    }

    function qrApi() {
        var api = (typeof window !== 'undefined') ? window.quickReplyApi : null;
        if (!api || typeof api.createSet !== 'function' || typeof api.createQuickReply !== 'function'
            || typeof api.addGlobalSet !== 'function' || typeof api.getSetByName !== 'function') return null;
        return api;
    }

    /* 装。已经有同名的集合就原地换里面的按钮，不重建集合——
     * 重建会换掉集合对象，而「全局快速回复集」里挂着的还是旧的那个，按钮就对不上了。
     * 返回 { n 装了几颗, enabled 酒馆的总开关开着没, fresh 是不是新建的 }。 */
    function installQuickReplies(picks) {
        var api = qrApi();
        if (!api) return Promise.reject(new Error('NOAPI'));
        var btns = qrButtons(picks);
        if (!btns.length) return Promise.reject(new Error('先勾上至少一条，再装。'));
        var existing = api.getSetByName(QR_SET_NAME);
        var ready = existing ? Promise.resolve(existing) : Promise.resolve(api.createSet(QR_SET_NAME, { disableSend: false, placeBeforeInput: false, injectInput: false }));
        return ready.then(function () {
            var set = api.getSetByName(QR_SET_NAME), i;
            if (existing && set && isArray(set.qrList)) {
                var ids = [];
                for (i = 0; i < set.qrList.length; i++) ids.push(set.qrList[i].id);
                for (i = 0; i < ids.length; i++) api.deleteQuickReply(QR_SET_NAME, ids[i]);
            }
            for (i = 0; i < btns.length; i++) api.createQuickReply(QR_SET_NAME, btns[i].label, { message: btns[i].message, title: btns[i].title });
            var global = [];
            try { global = api.listGlobalSets(); } catch (e) { global = []; }
            if (!isArray(global) || global.indexOf(QR_SET_NAME) < 0) api.addGlobalSet(QR_SET_NAME, true);
            var enabled = true;
            try { if (api.settings && api.settings.isEnabled === false) enabled = false; } catch (e2) { }
            return { n: btns.length, enabled: enabled, fresh: !existing };
        });
    }

    /* ---- 诊断包 ----
     * God 判得准不准、落的手合不合适，只有真模型能回答；不对了要来调提示词。
     * 以前只能一张张截日志。诊断包把「调提示词要看的东西」打成一段文字：
     * 版本、各页设置、此刻耳边、God 最近几次出手、日志尾巴、改过的提示词。
     *
     * 不带的东西（写死，不给开关）：
     *   密钥 —— 只说填没填；地址只留主机名。
     *   第一幕的秘密、禁词、线索原文 —— 只报字数 / 条数。
     *   随身须知正文 —— 那是你亲手按下去的底牌。
     *   罩里的案卷 —— 只报有没有、几条证据。
     *   盲玩 / 盲淋下还没亮出来的东西。
     * 最后整段再过一遍涂黑：凡是和秘密、案卷真相、须知连续五个字对得上的地方，
     * 一律换成 █——日志里那句「撞上了秘密（……）」本身就带着一截秘密。 */
    var DIAG_LOG_TAIL = 25;
    var DIAG_PIECE_MAX = 1200;
    var DIAG_TOTAL_MAX = 60000;
    var DIAG_GRAM = 5;

    function hostOf(url) {
        var m = /^\s*(?:[a-z][a-z0-9+.-]*:\/\/)?([^\/\s?#]+)/i.exec(String(url || ''));
        return m ? m[1].replace(/^[^@]*@/, '') : '';   // 地址里若夹了 user:pass@，一并去掉
    }

    function scrubSecrets(text, secrets) {
        text = String(text == null ? '' : text);
        var grams = Object.create(null), any = false, i, k;
        for (k = 0; k < (secrets || []).length; k++) {
            var flat = String(secrets[k] || '').replace(/\s+/g, '');
            if (!flat) continue;
            var size = Math.min(DIAG_GRAM, flat.length);
            if (!grams[size]) grams[size] = Object.create(null);
            for (i = 0; i + size <= flat.length; i++) { grams[size][flat.substr(i, size)] = 1; any = true; }
        }
        if (!any) return text;
        // 和秘密一样先把空白抽掉再比：秘密那句话被换行、空格隔开抄进来，照样认得出
        var flatT = '', pos = [];
        for (i = 0; i < text.length; i++) {
            if (!/\s/.test(text.charAt(i))) { flatT += text.charAt(i); pos.push(i); }
        }
        var mask = {};
        for (var n = 1; n <= DIAG_GRAM; n++) {
            if (!grams[n]) continue;
            for (i = 0; i + n <= flatT.length; i++) {
                if (grams[n][flatT.substr(i, n)] === 1) for (k = 0; k < n; k++) mask[pos[i + k]] = 1;
            }
        }
        var out = '';
        for (i = 0; i < text.length; i++) out += mask[i] === 1 ? '█' : text.charAt(i);
        return out;
    }

    function clip(text, max) {
        text = trim(text);
        max = max || DIAG_PIECE_MAX;
        return text.length > max ? (text.slice(0, max) + '…（后略 ' + (text.length - max) + ' 字）') : text;
    }

    function logTail(arr, n) {
        var out = [];
        if (!isArray(arr)) return out;
        for (var i = Math.max(0, arr.length - n); i < arr.length; i++) {
            var e = arr[i];
            out.push(String(e && e.t || '').slice(11, 19) + ' ' + clip(e && e.msg != null ? e.msg : e, 400));
        }
        return out;
    }

    /* 纯函数：一份快照进，一段文字出。快照由 diagSnapshot() 从现场收集。 */
    function diagText(snap) {
        var L = [], st = snap.st, i, x;
        function sec(title) { L.push(''); L.push('—— ' + title + ' ——'); }
        L.push('【小萤火诊断包】v' + snap.version + ' · ' + snap.at);
        L.push('（不含密钥、秘密、案卷、须知正文；和它们重合的字已涂黑成 █）');
        L.push('总闸：' + (snap.on ? '合着' : '拉着') + ' · 当前页：' + snap.page + ' · 注入深度：' + snap.depth);
        L.push('酒馆：' + [snap.caps.readback ? '注入口可读回' : '注入口读不回', snap.caps.deleted ? '有删楼事件' : '无删楼事件', snap.caps.genstart ? '有生成起飞事件' : '无生成起飞事件', snap.caps.slash ? '命令已注册' : '命令没注册上'].join(' · '));
        if (snap.ua) L.push('浏览器：' + clip(snap.ua, 160));

        sec('连接（密钥只说填没填）');
        for (i = 0; i < snap.conns.length; i++) {
            x = snap.conns[i];
            L.push(x.name + '：' + (x.tavern ? '用酒馆当前连接' : (x.host ? (x.host + ' · ' + (x.model || '（没填模型）') + ' · 密钥' + (x.key ? '已填' : '没填')) : '（没填，' + (x.fallback || '空着') + '）')));
        }

        if (!st) { sec('这个聊天'); L.push('（没有打开聊天）'); return finish(); }

        sec('帷幕沙漏');
        var sent = 0, dropped = 0;
        for (i = 0; i < st.clues.length; i++) { if (st.clues[i].dropped) dropped++; else if (st.clues[i].used) sent++; }
        L.push('状态 ' + st.status + ' · ' + word('kind', st.config.kind) + ' · ' + word('run_mode', st.config.run_mode) + ' · ' + (st.config.author_mode ? '作者模式' : '盲玩')
            + ' · 第 ' + st.clock.round + ' 轮 · 每 ' + st.config.interval + ' 轮一条');
        L.push('秘密 ' + trim(st.hidden_secret).length + ' 字 · 禁词 ' + (st.banned_words || []).length + ' 个 · 线索 ' + st.clues.length + ' 条（已送 ' + sent + '，越过 ' + dropped + (st.clock.active_id ? '，台上 1' : '') + '）');

        var ab = st.act_book;
        if (isObject(ab) && isArray(ab.acts) && ab.acts.length) {
            sec('星星点灯');
            L.push((ab.locked ? (ab.finished ? '已演完' : '开演着') : '没开演') + ' · ' + word('pilot', ab.pilot) + ' · 共 ' + ab.acts.length + ' 幕 · 当前第 ' + (ab.current_idx + 1) + ' 幕 · 第 ' + ab.s_round + ' 轮');
            if (isObject(ab.pilot_verdict)) L.push('领航员上一判：' + (ab.pilot_verdict.done ? 'DONE' : 'NOT_YET') + ' · ' + clip(ab.pilot_verdict.reason, 300));
            for (i = 0; i < ab.acts.length; i++) {
                x = ab.acts[i];
                L.push((i === ab.current_idx ? '▶ ' : '  ') + (i + 1) + '. ' + clip(x.name, 60) + '｜演：' + clip(x.play, 300) + '｜不准：' + clip(x.forbid, 200) + '｜到位：' + clip(x.done, 120));
            }
        }
        var sb = st.step_book;
        if (isObject(sb) && isArray(sb.steps) && sb.steps.length) {
            sec('剧情步骤');
            L.push((sb.on ? '推进中' : (sb.finished ? '走完了' : '没开始')) + ' · 共 ' + sb.steps.length + ' 步 · 贴着第 ' + (sb.cursor + 1) + ' 步 · ' + word('link', sb.link));
            L.push('想玩的：' + clip(sb.wish, 400));
            for (i = 0; i < sb.steps.length; i++) L.push((sb.on && i === sb.cursor ? '▶ ' : '  ') + (i + 1) + '. ' + clip(sb.steps[i].name, 40) + '：' + clip(sb.steps[i].text, 300));
        }
        var rb = st.rain_book;
        if (isObject(rb) && (rb.on || (isArray(rb.drops) && rb.drops.length))) {
            sec('剧情雨');
            L.push((rb.on ? '在下' : '停着') + ' · 每 ' + rb.every + ' 轮一场 · 第 ' + rb.s_round + ' 轮 · 勾了 ' + (rb.tones || []).length + ' 个签' + (rb.dice ? ' · 骰子' : '') + (rb.blind ? ' · 盲淋' : ''));
            if (trim(rb.taste)) L.push('玩家写给 God 的：' + clip(rb.taste, 400));
            var hideRain = !!rb.blind;
            if (rb.active) L.push('台上：' + ((hideRain && !rb.used) ? '有一场（盲淋，还没落下，不外带）' : ('「' + rb.active.name + '」〔' + (rb.active.tone || '') + '〕' + clip(rb.active.text, 500) + (rb.used ? '（已落过）' : '（还没落）'))));
            if (rb.planned) L.push('备着：' + (hideRain ? '有一场（盲淋，不外带）' : ('「' + rb.planned.drop.name + '」' + clip(rb.planned.drop.text, 500))));
            var drops = isArray(rb.drops) ? rb.drops : [];
            for (i = Math.max(0, drops.length - 5); i < drops.length; i++) {
                x = drops[i];
                L.push('第 ' + x.round + ' 轮 · 「' + x.name + '」〔' + (x.tone || '') + '〕' + clip(x.text, 500) + (trim(x.seed) ? '｜后手：' + clip(x.seed, 200) : ''));
            }
        }
        var bb = st.bump_book;
        if (isObject(bb) && (bb.on || (isArray(bb.bumps) && bb.bumps.length))) {
            sec('崎岖');
            L.push((bb.on ? '在山路上' : '走平路') + ' · ' + word('level', bb.level) + ' · 每 ' + bb.every + ' 轮看一眼 · 第 ' + bb.s_round + ' 轮');
            if (trim(bb.note)) L.push('玩家写给 God 的：' + clip(bb.note, 400));
            if (isObject(bb.last_look)) L.push('God 上一眼（第 ' + bb.last_look.round + ' 轮）：' + (bb.last_look.pass ? '放行' : '出坎') + ' · ' + clip(bb.last_look.note, 400));
            if (bb.active) L.push('立着：「' + bb.active.name + '」' + clip(bb.active.text, 500) + (bb.used ? '（已立过）' : '（还没立）'));
            var bumps = isArray(bb.bumps) ? bb.bumps : [];
            for (i = Math.max(0, bumps.length - 5); i < bumps.length; i++) {
                x = bumps[i];
                L.push('第 ' + x.round + ' 轮 · 「' + x.name + '」' + clip(x.text, 500) + '｜为什么出：' + clip(x.why, 200) + '｜怎样算过：' + clip(x.price, 200));
            }
        }
        var mb = st.mist_book;
        if (isObject(mb) && (mb.on || (isArray(mb.scenes) && mb.scenes.length))) {
            sec('萤火之罩');
            L.push((mb.on ? '罩开着' : '罩收着') + ' · 每 ' + mb.interval + ' 轮看一眼 · 第 ' + mb.s_round + ' 轮 · 走过 ' + mb.scenes.length + ' 处 · 落过 ' + (mb.events || []).length + ' 手');
            if (mb.case_on) L.push('案卷：' + (isObject(mb.casefile) ? ('有（证据 ' + ((mb.casefile.evidence || []).length) + ' 条' + (mb.case_revealed ? '，已揭底' : '，没揭底') + '；内容不外带）') : '还没编'));
            if (trim(mb.premise)) L.push('世界底稿：' + clip(mb.premise, 600));
            var cur = (mb.current_idx >= 0) ? mb.scenes[mb.current_idx] : null;
            if (cur) L.push('此刻所在：「' + cur.name + '」｜环境：' + clip(cur.env, 300) + '｜在场：' + clip(cur.cast, 200) + '｜规矩：' + clip(cur.rules, 300) + '｜出口：' + clip(cur.exit, 200));
            if (mb.event) L.push('台上这一手：〔' + mb.event.kind + '〕「' + mb.event.name + '」' + clip(mb.event.text, 500) + (mb.event_used ? '（已落过）' : '（还没落）'));
            if (mb.planned) L.push('备着：' + (mb.planned.scene ? ('换到「' + mb.planned.scene.name + '」') : (mb.planned.event ? ('〔' + mb.planned.event.kind + '〕「' + mb.planned.event.name + '」' + clip(mb.planned.event.text, 400)) : '')));
            var evs = isArray(mb.events) ? mb.events : [];
            for (i = Math.max(0, evs.length - 6); i < evs.length; i++) {
                x = evs[i];
                L.push('第 ' + x.round + ' 轮 · ' + (x.scene || '') + ' · 〔' + x.kind + '〕「' + x.name + '」' + clip(x.text, 400));
            }
        }

        sec('演员此刻耳边');
        var anyAir = false;
        for (i = 0; i < snap.air.length; i++) {
            x = snap.air[i];
            if (!x.on) continue;
            anyAir = true;
            L.push('〔' + x.name + ' · 深度 ' + x.depth + '〕');
            L.push(x.redact ? ('（' + x.redact + '）') : clip(x.text, 2500));
        }
        if (!anyAir) L.push('（什么都没挂）');

        sec('提示词');
        L.push('在用：' + (snap.preset.name || '内置'));
        if (!snap.preset.changed.length) L.push('（没有改过的格子）');
        for (i = 0; i < snap.preset.changed.length; i++) {
            L.push('〔改过：' + snap.preset.changed[i].title + '〕');
            L.push(clip(snap.preset.changed[i].text, 4000));
        }

        if (snap.usage.length) {
            sec('小萤火自己调了几次');
            for (i = 0; i < snap.usage.length; i++) {
                x = snap.usage[i];
                L.push(x.role + '：' + x.n + ' 次' + (x.fail ? '（' + x.fail + ' 次失败）' : '') + ' · 发 ' + x.sent + ' 字 · 收 ' + x.got + ' 字');
            }
        }

        var logs = [['帷幕日志', st.log], ['星灯日志', isObject(ab) ? ab.ledger : null], ['迷雾山雨日志', st.sky_ledger], ['罩内日志', isObject(mb) ? mb.ledger : null]];
        for (i = 0; i < logs.length; i++) {
            var tail = logTail(logs[i][1], DIAG_LOG_TAIL);
            if (!tail.length) continue;
            sec(logs[i][0] + '（最近 ' + tail.length + ' 条，旧 → 新）');
            for (var j = 0; j < tail.length; j++) L.push(tail[j]);
        }
        return finish();

        function finish() {
            var text = scrubSecrets(L.join('\n'), snap.secrets);
            if (text.length > DIAG_TOTAL_MAX) text = text.slice(0, DIAG_TOTAL_MAX) + '\n…（太长，后面截掉了）';
            return text;
        }
    }

    /* 从现场收集快照。所有「不该带出去」的判断都在这里和 diagText 里做完，外面拿到的已经是能贴出去的字。 */
    function diagSnapshot() {
        var s = settings(), st = story(), c = null, t = {};
        try { c = ctx(); t = c.eventTypes || c.event_types || {}; } catch (e) { }
        var conns = [], defs = [
            ['编译（帷幕沙漏）', 'api', '', !!s.use_tavern],
            ['调度员 / God（帷幕沙漏）', 'api2', '复用编译连接', false],
            ['切星（星星点灯）', 'act_api', '', !!(s.act_api && s.act_api.use_tavern)],
            ['领航员（星星点灯）', 'api3', '复用切星连接', false],
            ['God（迷雾山雨）', 'mist_api', '', false],
            ['God（萤火之罩）', 'dome_api', '', false]
        ];
        for (var i = 0; i < defs.length; i++) {
            var p = isObject(s[defs[i][1]]) ? s[defs[i][1]] : {};
            conns.push({ name: defs[i][0], host: hostOf(p.url), model: trim(p.model), key: !!trim(p.key), tavern: defs[i][3], fallback: defs[i][2] });
        }
        var air = [], rows = onAirRows(st);
        for (i = 0; i < rows.length; i++) {
            var r = rows[i], redact = '';
            if (r.hidden) redact = '盲玩 / 盲淋：有一段挂着，不外带';
            else if (r.name === '随身须知' && r.on) redact = '须知正文不外带，' + trim(r.text).length + ' 字';
            air.push({ name: r.name, depth: r.depth, on: r.on, text: redact ? '' : r.text, redact: redact });
        }
        var preset = { name: '', changed: [] };
        try {
            var eff = activePresetFor(st);
            if (eff) {
                preset.name = eff.name;
                for (i = 0; i < PROMPT_SLOT_META.length; i++) {
                    var key = PROMPT_SLOT_META[i].key;
                    if (typeof eff[key] === 'string' && trim(eff[key]) !== trim(BUILTIN_PROMPTS[key])) preset.changed.push({ title: PROMPT_SLOT_META[i].title, text: eff[key] });
                }
            }
        } catch (e) { }
        var secrets = [];
        if (st) {
            secrets.push(st.hidden_secret);
            secrets = secrets.concat(st.protected_words || [], st.banned_words || []);
            if (isObject(st.act_book)) secrets.push(st.act_book.brief);
            var mb = st.mist_book;
            if (isObject(mb) && isObject(mb.casefile)) {
                secrets.push(mb.casefile.truth);
                secrets.push(mb.casefile.oneline);
                var evd = mb.casefile.evidence;
                // 没发出去的证据也是案卷的一部分：发过的那些已经是演员看得见的了，照旧涂黑也无妨
                if (isArray(evd)) for (i = 0; i < evd.length; i++) secrets.push(isObject(evd[i]) ? evd[i].text : evd[i]);
            }
        }
        return {
            version: VERSION, at: nowIso(), ua: (typeof navigator !== 'undefined' && navigator.userAgent) || '',
            on: isOn(), page: s.page || 'veil', depth: s.depth,
            caps: { readback: !!(c && isObject(c.extensionPrompts)), deleted: !!t.MESSAGE_DELETED, genstart: !!t.GENERATION_STARTED, slash: slashReady },
            conns: conns, st: st, air: air, preset: preset, usage: usageRows(st), secrets: secrets
        };
    }

    function bindKitEvents($root) {
        // 删楼提示上的三个新键
        function after(which) {
            if (!floorNote) return;
            floorNote[which] = null;
            if (!floorNote.veil && !floorNote.step && !floorNote.rain && !floorNote.bump && !floorNote.dome) floorNote = null;
            renderFloorNote();
        }
        $root.on('click', '.lcl2-note-rain', function () { rainRedo(); after('rain'); });
        $root.on('click', '.lcl2-note-bump', function () { bumpRedo(); after('bump'); });
        $root.on('click', '.lcl2-note-dome', function () { domeRedo(); after('dome'); });

        // 开局默认
        $root.on('click', '#lcl2_defaults_save', function () {
            var st = story();
            if (!st) return toast('请先打开一个聊天', 'warning');
            // 让几本账都在（没开过那一页的话账本还没建）：建出来才有旋钮可存
            try { actBook(); stepBook(); rainBook(); bumpBook(); mistBook(); } catch (e) { }
            var d = defaultsFrom(st);
            if (!d) return toast('这个聊天里没有可存的配置', 'warning');
            var s = settings();
            if (isObject(s.defaults) && !window.confirm('已经存过一份默认，用这个聊天的配置覆盖它？')) return;
            s.defaults = d;
            saveSettings();
            renderDefaults();
            toast('存好了。之后新开的聊天会这样开局（只带旋钮，不带秘密、大纲、底稿）', 'success');
        });
        $root.on('click', '#lcl2_defaults_clear', function () {
            if (!window.confirm('清掉存着的默认？新聊天会回到出厂配置。已经开过的聊天不受影响。')) return;
            settings().defaults = null;
            saveSettings();
            renderDefaults();
        });
        $root.on('click', '#lcl2_defaults_apply', function () {
            var st = story(), d = settings().defaults;
            if (!st) return toast('请先打开一个聊天', 'warning');
            if (!isObject(d)) return;
            try { actBook(); stepBook(); rainBook(); bumpBook(); mistBook(); } catch (e) { }
            var busy = defaultsBusy(st), done = [], skipped = [];
            var target = { veil: st.config, act: st.act_book, step: st.step_book, rain: st.rain_book, bump: st.bump_book, dome: st.mist_book };
            for (var i = 0; i < DEFAULT_PARTS.length; i++) {
                var part = DEFAULT_PARTS[i][0];
                if (!isObject(d[part])) continue;
                if (busy[part]) { skipped.push(DEFAULT_PARTS[i][1]); continue; }
                if (applyDefaultsTo(part, target[part], d)) done.push(DEFAULT_PARTS[i][1]);
            }
            saveStory();
            renderPanel();
            if (!done.length && !skipped.length) return toast('没有可套的', 'info');
            toast((done.length ? '已套到：' + done.join('、') : '一样都没套') + (skipped.length ? '。正跑着的没动：' + skipped.join('、') : ''), skipped.length ? 'warning' : 'success');
        });

        // 快捷命令：点命令本身复制它（它在 label 里，不拦的话会顺带把前面的勾也点了）
        $root.on('click', '.lcl2-cmd .lcl2-code', function (e) {
            e.preventDefault();
            var cmd = String($(this).attr('data-cmd') || '');
            if (!cmd) return;
            copyText(cmd).then(function () { toast('已复制 ' + cmd, 'success'); },
                function () { toast('这个浏览器不让自动复制，手动记一下：' + cmd, 'warning'); });
        });
        // 勾了哪几条要装成按钮：记进界面偏好
        $root.on('change', '.lcl2-cmd input[data-pick]', function () {
            var picks = [];
            $root.find('.lcl2-cmd input[data-pick]:checked').each(function () { picks.push(String($(this).attr('data-pick'))); });
            uiPrefs().qr = picks;
            saveSettings();
        });
        $root.on('click', '#lcl2_qr_install', function () {
            var picks = qrPicks(uiPrefs());
            var api = qrApi();
            if (!api) {
                $('#lcl2_qr_state').text('这个酒馆不让扩展直接装快速回复（版本太老，或「快速回复」扩展被关了）。改用文件：小萤火文件夹里有一个 Luciole-QuickReply.json，在「扩展程序 → 快速回复 → 编辑快速回复」那一排图标里点「导入」选它，再把「小萤火」加进「全局快速回复集」。');
                return toast('这个酒馆不让扩展直接装快速回复，改用文件导入——做法写在按钮下面了', 'warning');
            }
            if (api.getSetByName(QR_SET_NAME) && !window.confirm('酒馆里已经有一个叫「' + QR_SET_NAME + '」的快速回复集。重装会把它里面的按钮换成现在勾的这几颗（你在里面自己加的也会没）。确定？')) return;
            var $btn = $(this).prop('disabled', true);
            installQuickReplies(picks).then(function (r) {
                if (r.enabled) {
                    $('#lcl2_qr_state').text('装好了：聊天框上方多了 ' + r.n + ' 颗按钮。想增减，改一下勾选再点一次。');
                    toast('装好了，聊天框上方多了 ' + r.n + ' 颗按钮', 'success');
                } else {
                    $('#lcl2_qr_state').text(r.n + ' 颗按钮已经装进酒馆，但酒馆的「快速回复」总开关还关着，所以现在看不到。去「扩展程序 → 快速回复」勾上「启用快速回复」就出来了（只用勾这一下）。');
                    toast('按钮装好了，但酒馆的「快速回复」总开关还关着——怎么开写在按钮下面了', 'warning');
                }
            }, function (err) {
                $('#lcl2_qr_state').text('没装成：' + (err && err.message || err));
                toast('没装成：' + (err && err.message || err), 'error');
            }).then(function () { $btn.prop('disabled', false); });
        });

        // 诊断包
        $root.on('click', '#lcl2_diag_copy', function () {
            var text;
            try { text = diagText(diagSnapshot()); }
            catch (e) { return toast('诊断包没打成：' + (e && e.message || e), 'error'); }
            $('#lcl2_diag_text').val(text);
            copyText(text).then(function () { toast('诊断包已复制（' + text.length + ' 字）。贴给帮你调的人就行；下面的框里能看到里面有什么', 'success'); },
                function () { toast('这个浏览器不让自动复制——内容在下面的框里，全选复制带走', 'warning'); });
        });
    }

    /* ================================================================
     * 9. 启动
     * ================================================================ */

    function mountPanel() {
        var $body = $('body');
        if (!$body.length) return false;
        if (!$('#' + PANEL_ID).length) {
            $body.append(panelHtml());
            bindPanelEvents();
            renderCmds();
            applyUiMemory();
        }
        makeFloater();
        makeSettingsEntry();
        makeWandEntry();
        applyTheme();
        applyDock();
        syncPowerUi();
        renderPanel();
        return true;
    }

    /* 萤火虫浮标：默认停在 #sheld 右下，可拖动；
     * 结构与停泊属性兼容避风塘（Harbor Bar 会将其收进 #extensionHarborDock）。 */
    function makeFloater() {
        if ($('#lcl2_floater').length) return;
        var host = $('#sheld');
        var el = $('<div id="lcl2_floater" class="lcl2-floater" title="小萤火"></div>');
        if (!host.length) { host = $('body'); el.addClass('lcl2-floater-fixed'); }
        el.append('<span class="lcl2-firefly" aria-hidden="true"></span>');
        el.append('<span class="lcl2-float-badge" aria-hidden="true"></span>');   // 干活中 / 有报错 的小角标
        host.append(el);
        if (!settings().show_floater) el.hide();

        var dragging = false, moved = false, ox = 0, oy = 0;
        function start(x, y) { dragging = true; moved = false; var off = el.offset(); ox = x - off.left; oy = y - off.top; }
        function move(x, y) {
            if (!dragging) return;
            // 被避风塘停泊时不允许拖走
            if (el.closest('#extensionHarborDock').length) { dragging = false; return; }
            moved = true;
            el.css({ left: (x - ox) + 'px', top: (y - oy) + 'px', right: 'auto', bottom: 'auto' });
        }
        function end() { if (dragging && !moved) togglePanel(); dragging = false; }
        el.on('mousedown', function (e) { start(e.pageX, e.pageY); e.preventDefault(); });
        $(document).on('mousemove.lcl2', function (e) { move(e.pageX, e.pageY); }).on('mouseup.lcl2', end);
        el.on('touchstart', function (e) { var t = e.originalEvent.touches[0]; start(t.pageX, t.pageY); });
        el.on('touchmove', function (e) { var t = e.originalEvent.touches[0]; move(t.pageX, t.pageY); e.preventDefault(); });
        el.on('touchend', end);
    }

    /* 扩展设置区只留一个两行小入口，避免长内容与其他扩展叠版 */
    function makeSettingsEntry() {
        if ($('#lcl2_drawer').length) return;
        var $host = $('#extensions_settings2');
        if (!$host.length) $host = $('#extensions_settings');
        if (!$host.length) return;
        $host.append(
            '<div id="lcl2_drawer" class="inline-drawer">' +
            '  <div class="inline-drawer-toggle inline-drawer-header"><span class="lcl2-b"><span class="lcl2-mark lcl2-mark-s" aria-hidden="true"></span>小萤火 <span class="lcl2-sm">v' + VERSION + '</span></span>' +
            '    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>' +
            '  <div class="inline-drawer-content"><div class="lcl2-drawer-inner">' +
            '    <button id="lcl2_open_panel" class="menu_button">打开小萤火面板</button>' +
            '    <label class="checkbox_label"><input id="lcl2_enabled" type="checkbox"><span>启用小萤火（总电闸）</span></label>' +
            '    <label class="checkbox_label"><input id="lcl2_show_floater" type="checkbox"><span>显示萤火虫浮标</span></label>' +
            '  </div></div>' +
            '</div>');
        $('#lcl2_open_panel').on('click', showPanel);
        $('#lcl2_enabled').prop('checked', isOn()).on('change', function () {
            setPower($(this).prop('checked'));
        });
        $('#lcl2_show_floater').prop('checked', !!settings().show_floater).on('change', function () {
            var s = settings();
            s.show_floater = $(this).prop('checked');
            saveSettings();
            $('#lcl2_floater').toggle(s.show_floater);
        });
    }

    /* 魔杖菜单入口 */
    function makeWandEntry() {
        if ($('#lcl2_wand').length) return;
        var menu = $('#extensionsMenu');
        if (!menu.length) return;
        var item = $('<div id="lcl2_wand" class="list-group-item flex-container flexGap5 interactable" tabindex="0"><span class="lcl2-wand-dot"></span><span>小萤火</span></div>');
        item.on('click', showPanel);
        menu.append(item);
    }

    /* Slash command：让用户能把「随身须知」绑成 Quick Reply，
     * 在发送消息前一键带上——那正是她信息最全的时刻。
     * 注册失败不影响插件其余部分，面板上有等效按钮兜底。 */
    function bindChatEvents() {
        var c = ctx();
        var ev = c.eventSource;
        var t = c.eventTypes || c.event_types;
        if (!ev || !t) return false;
        /* 总电闸（上层）。闸关着就整个不进内核——轮钟不走、线索不退役、
         * 后台规划不起飞。账本停在拉闸那一刻，合闸即续。 */
        ev.on(t.MESSAGE_SENT, function () {
            try { clearFloorNote(); } catch (e) { }   // 人已经接着往下玩了，那条「要不要退」就不问了
            if (!isOn()) return;
            var meta = ctx().chatMetadata, st = meta && meta[EXT_NAME];
            if (!st) return;
            if (turnDesk) {
                try { beforeTurn(st); }
                catch (e) {
                    turnDesk = null;  // 不能让留点失败阻断发言
                    toast('留点失败，自动留点已暂停，本轮剧情继续。', 'warning');
                }
            }
            advanceRound(st);
        });
        ev.on(t.MESSAGE_RECEIVED, function () {
            if (!isOn()) return;
            try { rememberChatLen(); } catch (e) { }
            var meta = ctx().chatMetadata, st = meta && meta[EXT_NAME];
            if (!st) return;
            try { if (st.status === 'lit') onAiMessage(); } catch (e) { log('✗ 运行异常：' + (e && e.message)); }
            try { if (st.act_book && st.act_book.locked) actOnAiMessage(); } catch (e) { log('✗ 星灯异常：' + (e && e.message)); }
            try { if (st.step_book && st.step_book.on) stepOnAiMessage(); } catch (e) { log('✗ 步骤异常：' + (e && e.message)); }
            try { if (st.mist_book && st.mist_book.on) mistOnAiMessage(); } catch (e) { log('✗ 萤火之罩异常：' + (e && e.message)); }
            try { if (st.rain_book && st.rain_book.on) rainOnAiMessage(); } catch (e) { log('✗ 剧情雨异常：' + (e && e.message)); }
            try { if (st.bump_book && st.bump_book.on) bumpOnAiMessage(); } catch (e) { log('✗ 崎岖异常：' + (e && e.message)); }   // 排在雨后面：雨已经起飞，坎这一眼就不看
        });
        if (t.GENERATION_STARTED && t.GENERATION_ENDED) {
            ev.on(t.GENERATION_STARTED, function (kind, opts, dryRun) { if (!dryRun) turnGenerating = true; });
            ev.on(t.GENERATION_ENDED, function () { turnGenerating = false; });
            if (t.GENERATION_STOPPED) ev.on(t.GENERATION_STOPPED, function () { turnGenerating = false; });
        }
        // 只校验已落账的裁决，不自动重新调用模型。老酒馆在翻幕前仍会复核。
        if (t.MESSAGE_SWIPED) ev.on(t.MESSAGE_SWIPED, onPilotEdit);
        if (t.MESSAGE_EDITED) ev.on(t.MESSAGE_EDITED, onPilotEdit);
        if (t.MESSAGE_DELETED) ev.on(t.MESSAGE_DELETED, onPilotEdit);
        /* 删楼。小萤火的轮数只会往前走——删掉一轮重发，会被当成新的一轮。
         * 这里不替玩家改账本（改错了更难查），只问一句要不要退。
         * 酒馆的「重新生成」也发这个事件（它先删掉上一条回复再重写），那不是玩家在删楼——
         * 所以必须同时听得到 GENERATION_STARTED 才启用：分不清的话，宁可不问，也不每次重抽都来打扰。
         * 老酒馆缺任何一个事件就不听，行为与旧版一致。 */
        if (t.MESSAGE_DELETED && t.GENERATION_STARTED) {
            ev.on(t.GENERATION_STARTED, function (type, opts, dryRun) {
                try { noteGenerationStart(type, dryRun); } catch (e) { }
            });
            ev.on(t.MESSAGE_DELETED, function () {
                try { onFloorsDeleted(); } catch (e) { }
            });
        }
        /* 切聊天是例外：闸关着也得跑，否则上一个聊天的注入会跟着串场。
         * 两个 onChatChanged 内部已各自处理停用态（只清不还原）。 */
        ev.on(t.CHAT_CHANGED, function () {
            turnDesk = null;
            turnGenerating = false;
            clearTurnPreview();
            try { clearUndo(); clearAlerts(); clearFloorNote(); rememberChatLen(); } catch (e) { }   // 撤销、报错、删楼提示都只属于刚才那个聊天
            try { onChatChanged(); } catch (e) { }
            try { actOnChatChanged(); } catch (e) { }
            try { stepOnChatChanged(); } catch (e) { }
            try { mistOnChatChanged(); } catch (e) { }
            try { rainOnChatChanged(); } catch (e) { }
            try { bumpOnChatChanged(); } catch (e) { }
        });
        return true;
    }

    function boot(attempt) {
        attempt = attempt || 0;
        var ready = false;
        try {
            ready = !!(window.SillyTavern && SillyTavern.getContext && ctx());
        } catch (e) { ready = false; }
        if (!ready || !mountPanel()) {
            if (attempt < 40) return void setTimeout(function () { boot(attempt + 1); }, 500);
            return;
        }
        var caps = capabilityReport();
        if (!caps.core_ok) {
            toast('小萤火无法启动：本酒馆版本缺少 ' + caps.missing.join('、'), 'error');
            return;
        }
        registerSlashCommands();
        bindChatEvents();
        clearInjection();     // 开机先清一次，防止上次会话残留
        syncPowerUi();        // 电闸状态先上墙，再走还原——否则关着闸重启，开关会显示成开的
        onChatChanged();      // 用现场还原逻辑完成首次装载（内含守卫自检）
        reportGuardOnce();    // 若开机时已有聊天，这里就报了；没有则等首次切换
        if (!isOn()) console.log('[Luciole ' + VERSION + '] 总闸处于拉下状态，本次不参与生成。');
        console.log('[Luciole ' + VERSION + '] 小萤火已就位。守卫来源：' + (chatToken() ? chatTokenSource : '无'));
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { boot(0); });
    } else {
        boot(0);
    }
}());
