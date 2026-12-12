// 使用感（v3.11）流程测试：从 index.js 抠出真实函数，只把账本、日志、面板换成假的。
// 管的是：引路条、搬家（三幕）、抄连接、撤销放回、报错上墙、浮标状态，
// 以及 v3.12 的：文字闸（演什么 / 幕名）、演员此刻耳边、记账、删楼提示、接着想下一段。
// 跑法：node t-ux.js
var fs = require('fs'), path = require('path');
var src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(name) {
  var lines = src.split('\n');
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('    function ' + name + '(') === 0) {
      for (var k = i + 1; k < lines.length; k++) if (/^    }\s*$/.test(lines[k])) return lines.slice(i, k + 1).join('\n');
    }
  }
  throw new Error('no fn ' + name);
}
var fns = ['trim', 'clamp', 'isObject', 'isArray', 'uid', 'nowIso', 'guardedFragment', 'forbidLeakCheck', 'actLeak', 'sceneLeak', 'blankAct', 'blankStep',
  'containsBanned', 'hasResidualMacro', 'overlapsSecret', 'vetClues', 'blankStory', 'blankVerdict',
  'guideSteps', 'putBack', 'strList', 'oneOf', 'packBoard', 'unpackBoard', 'importBoard', 'copyConnProfile',
  'noteAlert', 'liveAlert', 'turnBusy', 'floaterState',
  'onAirRows', 'tally', 'usageRole', 'usageRows', 'kchars', 'floorNoteFor', 'isRegenDelete', 'isContinueWish', 'stepContinueWish',
  'redoPeek', 'redoSlot', 'domeRedoPeek',
  'defaultFields', 'cleanDefaultValue', 'pickDefaults', 'defaultsFrom', 'applyDefaultsTo', 'word', 'defaultsSummary', 'defaultsBusy',
  'hostOf', 'scrubSecrets', 'clip', 'logTail', 'diagText',
  'qrPicks', 'qrButtons', 'qrSetFile', 'qrApi', 'installQuickReplies'];
// 顶层的表（var X = [ … ]; / var X = { … };）按缩进整块抠出来
function grabVar(name) {
  var lines = src.split('\n');
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('    var ' + name + ' = ') === 0) {
      if (/;\s*$/.test(lines[i])) return lines[i];
      for (var k = i + 1; k < lines.length; k++) if (/^    [\]}];\s*$/.test(lines[k])) return lines.slice(i, k + 1).join('\n');
    }
  }
  throw new Error('no var ' + name);
}
var kitVars = ['DEFAULT_PARTS', 'DEFAULT_WORDS', 'DIAG_LOG_TAIL', 'DIAG_PIECE_MAX', 'DIAG_TOTAL_MAX', 'DIAG_GRAM', 'LC_COMMANDS', 'QR_SET_NAME'].map(grabVar).join('\n');
var window = { quickReplyApi: null };   // 酒馆给扩展留的快速回复接口：测试里换成假的
var QR_FILE = path.join(__dirname, 'Luciole-QuickReply.json');
var REGEN_WINDOW_MS = 5000;
var PROSE_LEAK_WINDOW = 8, SECRET_OVERLAP_WINDOW = 12, CONTINUE_MARK = '【续】';
var INJECT_KEY = 'k_clue', INJECT_KEY_ACT = 'k_act', INJECT_KEY_BRIEF = 'k_brief', INJECT_KEY_MIST = 'k_mist', INJECT_KEY_STEP = 'k_step', INJECT_KEY_RAIN = 'k_rain', INJECT_KEY_BUMP = 'k_bump';
var ONAIR_CHANNELS = [[INJECT_KEY_BUMP, '崎岖', '第三幕 · 贴耳'], [INJECT_KEY_RAIN, '剧情雨', '第三幕 · 贴耳'], [INJECT_KEY_STEP, '剧情步骤', '第二幕 · 贴耳'], [INJECT_KEY, '线索', '第一幕'], [INJECT_KEY_BRIEF, '随身须知', '手动 · 一次性'],
  [INJECT_KEY_ACT, '幕本', '第二幕 · 常驻'], [INJECT_KEY_MIST, '此刻所在', '第三幕 · 常驻']];
var USAGE_ORDER = ['编译 / 习性单', '调度员', 'God（帷幕）', '切星 / 想步骤', '领航员', 'God（雾林）', 'God（剧情雨）', 'God（崎岖）'];
var RAIN_TONES = ['狗血', '天马行空', '搞笑', '修罗场', '虐心', '发糖', '惊悚', '奇遇'];
var rbk = null, depot = [], depotSeq = 0;
function rainBook() { return rbk; }
// 自拟预设仓：这里只验搬家，仓本身的规矩在 t-rain.js
function rainPresets() { return depot; }
function rainPicks(rb) {
  var out = [];
  (rb && rb.tones || []).forEach(function (k) {
    if (RAIN_TONES.indexOf(k) >= 0) return out.push({ key: k, name: k, text: '', own: false });
    depot.forEach(function (p) { if (p.id === k) out.push({ key: k, name: p.name, text: p.text, own: true }); });
  });
  return out;
}
function addRainPreset(name, text) {
  if (RAIN_TONES.indexOf(name) >= 0) return '撞内置名';
  var p = { id: 'rp_' + (++depotSeq), name: name, text: text }; depot.push(p); return p;
}
function rainLog(m) { mistLogs.push(m); }
var air = {}, mb = null, veilLogs = [], mistLogs = [], cleared = 0, chatTok = 'A';
function onAirNow(key) { return air[key] || { text: '', depth: null }; }
function mistBook() { return mb; }
function log(m) { veilLogs.push(m); }
function mistLog(m) { mistLogs.push(m); }
function clearInjection() { cleared++; }
function vetHabitLine(line) { return /狐狸/.test(line) ? '撞秘密' : ''; }
function chatToken() { return chatTok; }
function chatChangedSince(t) { return !!t && t !== chatTok; }
function panelClosed() { return true; }
function renderUsageSoon() {}
var ACT_MAX = 12, ACT_FIELD_MAX = 600, STEP_MAX = 20, STEP_FIELD_MAX = 400;
var BOARD_TAG = 'luciole-storyboard';
var ALERT_TTL_MS = 15 * 60 * 1000;
var rehearsal = null, turnDesk = null;
var alerts = { veil: null, act: null, mist: null, dome: null };
var compileState = { running: false }, habitsState = { running: false }, splitState = { running: false }, stepSplitState = { running: false };
var planFlight = null, pilotFlight = null, mistFlight = null, rainFlight = null, bumpFlight = null;
var on = true, secret = '', ab, sb, st, logs = [], toasts = [], renders = 0;
function isOn() { return on; }
function story() { return st; }
function actBook() { return ab; }
function stepBook() { return sb; }
function saveStory() {}
function actLog(m) { logs.push(m); }
function toast(m, k) { toasts.push([m, k]); }
function renderActPanel() { renders++; }
function renderAlerts() {}
function syncFloater() {}
var now = 1000000; var realNow = Date.now; Date.now = function () { return now; };
eval(kitVars + '\n' + fns.map(grab).join('\n'));

var fails = 0;
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) { fails++; console.log('✗', msg, '\n   got', JSON.stringify(a), '\n   want', JSON.stringify(b)); } else console.log('✓', msg); }
function freshStory() {
  return { status: 'empty', hidden_secret: secret, clues: [], config: { run_mode: 'uniform' } };
}
function freshSettings() {
  return { use_tavern: false, api: { url: '', key: '', model: '', timeout_s: 240, max_tokens: 4000 },
    act_api: { url: '', key: '', model: '', timeout_s: 240, max_tokens: 4000, use_tavern: false },
    mist_api: { url: '', key: '', model: '' }, dome_api: { url: '', key: '', model: '' } };
}
function shape(steps) { return steps && steps.map(function (x) { return x.label + (x.done ? '✓' : '') + (x.cur ? '←' : ''); }).join(' '); }

// 1. 引路条
st = freshStory(); var s = freshSettings();
eq(guideSteps('veil', null, s), null, '没开聊天：不出引路条');
eq(shape(guideSteps('veil', st, s)), '接连接← 写秘密 编译 点亮', '空白故事：从接连接开始');
s.api.url = 'https://x';
eq(shape(guideSteps('veil', st, s)), '接连接✓ 写秘密← 编译 点亮', '填了地址：轮到写秘密');
s.api.url = ''; s.use_tavern = true;
eq(shape(guideSteps('veil', st, s)), '接连接✓ 写秘密← 编译 点亮', '用酒馆连接也算接上');
st.hidden_secret = '她不是亲生的';
eq(shape(guideSteps('veil', st, s)), '接连接✓ 写秘密✓ 编译← 点亮', '写了秘密：轮到编译');
st.clues = [{ id: 'c1' }]; st.status = 'compiled';
eq(shape(guideSteps('veil', st, s)), '接连接✓ 写秘密✓ 编译✓ 点亮←', '编译好了：轮到点亮');
st.config.run_mode = 'supervise'; st.clues = []; st.status = 'empty';
eq(shape(guideSteps('veil', st, s)), '接连接✓ 写秘密✓ 点亮←', 'AI 监督：没有编译这一步');
st.status = 'lit';
eq(guideSteps('veil', st, s), null, '点亮之后引路条退场');
st.status = 'finished';
eq(guideSteps('veil', st, s), null, '送完了也不出');

st = freshStory(); s = freshSettings();
eq(shape(guideSteps('act', st, s)), '接连接← 备幕本 开演', '第二幕：账本都还没建也能出');
st.act_book = { locked: false, acts: [{ name: 'a' }] };
eq(shape(guideSteps('act', st, s)), '接连接✓ 备幕本✓ 开演←', '手写了幕：不用连接也算过，轮到开演');
st.act_book.locked = true;
eq(guideSteps('act', st, s), null, '开演之后退场');
st.act_book = { locked: false, acts: [] }; st.step_book = { steps: [{ name: 'x', text: 'y' }] };
eq(guideSteps('act', st, s), null, '只玩剧情步骤的人不被催着备幕本');

st = freshStory(); s = freshSettings();
eq(shape(guideSteps('mist', st, s)), '接连接← 挑口味 开雨', '第三幕：主路是剧情雨，从接连接开始');
s.mist_api.url = 'https://g'; st.mist_book = { on: false, premise: '无限流' };
eq(shape(guideSteps('mist', st, s)), '接连接✓ 挑口味← 开雨', '只写了雾林底稿：不算挑过口味（林子是可选的，不催）');
st.rain_book = { on: false, tones: ['狗血'], taste: '' };
eq(shape(guideSteps('mist', st, s)), '接连接✓ 挑口味✓ 开雨←', '勾了调子：轮到开雨');
st.rain_book = { on: false, tones: ['rp_早就删了的'], taste: '' };
eq(shape(guideSteps('mist', st, s)), '接连接✓ 挑口味← 开雨', '勾着的签在仓里已经没有了：不算挑过');
st.rain_book = { on: false, tones: [], taste: '多来点修罗场' };
eq(shape(guideSteps('mist', st, s)), '接连接✓ 挑口味✓ 开雨←', '只写了一句想看的：也算挑过');
st.rain_book.on = true;
eq(guideSteps('mist', st, s), null, '开雨之后退场');
st.rain_book.on = false; st.mist_book.on = true;
eq(shape(guideSteps('mist', st, s)), '接连接✓ 挑口味✓ 开雨←', 'v3.17 萤火之罩开着不算迷雾山雨页跑起来了：两页各管各的引路条');
st.mist_book.on = false; st.bump_book = { on: true };
eq(guideSteps('mist', st, s), null, '只上了山路没开雨：也退场');
delete st.bump_book;
// v3.17 第四页 · 萤火之罩
st = freshStory(); s = freshSettings();
eq(shape(guideSteps('dome', st, s)), '接连接← 写底稿 入罩', '萤火之罩：从接连接开始');
s.dome_api.url = 'https://g'; s.mist_api.url = '';
eq(shape(guideSteps('dome', st, s)), '接连接✓ 写底稿← 入罩', '看的是这一页自己的连接，不是迷雾山雨的');
st.mist_book = { on: false, premise: '', case_on: true };
eq(shape(guideSteps('dome', st, s)), '接连接✓ 写底稿✓ 入罩←', '没写底稿但勾了藏案子：也算过（God 照角色卡编）');
st.mist_book = { on: false, premise: '无限流', case_on: false };
eq(shape(guideSteps('dome', st, s)), '接连接✓ 写底稿✓ 入罩←', '写了底稿：轮到入罩');
st.mist_book.on = true;
eq(guideSteps('dome', st, s), null, '入罩之后退场');
eq(guideSteps('nope', st, s), null, '不认识的页不出');

// 2. 撤销放回
var arr = ['a', 'b', 'd'];
putBack(arr, 2, 'c'); eq(arr, ['a', 'b', 'c', 'd'], '放回原位');
putBack(arr, 99, 'z'); eq(arr[arr.length - 1], 'z', '原位已经超出长度：放到末尾');
putBack(arr, -3, '0'); eq(arr[0], '0', '负数位置：放到开头');

// 3. 抄连接
s = freshSettings();
eq(copyConnProfile(s, 'api', 'act_api'), false, '源头没填地址：不抄');
s.api = { url: 'https://a', key: 'sk-a', model: 'm-a', timeout_s: 300, max_tokens: 8000, temperature: 0.8 };
s.act_api.use_tavern = true;
eq(copyConnProfile(s, 'api', 'act_api'), true, '抄到切星');
eq([s.act_api.url, s.act_api.key, s.act_api.model, s.act_api.timeout_s, s.act_api.max_tokens, s.act_api.use_tavern],
  ['https://a', 'sk-a', 'm-a', 300, 8000, true], '地址密钥模型超时上限都抄了，「用酒馆连接」不动');
eq(copyConnProfile(s, 'api', 'mist_api'), true, '抄到 God');
eq([s.mist_api.url, s.mist_api.timeout_s], ['https://a', undefined], 'God 那格没有超时字段就不硬塞');
s.act_api.url = 'https://changed';
eq(s.api.url, 'https://a', '抄完各改各的：改这页不动那页');
eq(copyConnProfile(s, 'api', 'api'), false, '自己抄自己：不动');
eq(copyConnProfile(s, 'nope', 'api'), false, '不认识的槽：不动');

// 4. 分镜搬家：打包 → 解包
ab = { outline: '先相爱，再误会', acts: [blankAct('相爱', '甜', '牵手', '不准分手', 'compiled'), blankAct('误会', '虐', '摔门', '不准和好', 'hand')] };
ab.acts[1].rounds = 8;
sb = { wish: '去登山', steps: [blankStep('山脚', '野莓熟了', 'compiled'), blankStep('大雨', '雨砸下来', 'compiled')] };
var packed = packBoard(ab, sb);
var b = unpackBoard(packed);
eq([b.outline, b.acts.length, b.acts[1].name, b.acts[1].rounds, b.acts[0].forbid, b.wish, b.steps.length, b.steps[1].text],
  ['先相爱，再误会', 2, '误会', 8, '不准分手', '去登山', 2, '雨砸下来'], '打包再解包：原样回来');
eq(packed.indexOf('"id"') < 0 && packed.indexOf('fired_round') < 0, true, '不带 id 和进度');
eq(unpackBoard('你看这个：\n```json\n' + packed + '\n```\n谢谢').acts.length, 2, '前后带了别的字、包了代码块也认');
function throws(fn) { try { fn(); return null; } catch (e) { return e.message; } }
eq(/没找到/.test(throws(function () { unpackBoard('随便一段话'); })), true, '不是那段东西：说人话');
eq(/读不出来/.test(throws(function () { unpackBoard('{"luciole":"luciole-storyboard",'); })), true, '被截断：说人话');
eq(/不是小萤火/.test(throws(function () { unpackBoard('{"acts":[{"name":"a"}]}'); })), true, '别的 JSON 不认');
eq(/是空的/.test(throws(function () { unpackBoard(JSON.stringify({ luciole: BOARD_TAG, acts: [{ play: '没名字' }], steps: [{ name: '没正文' }], veil: { secret: '  ' }, mist: { premise: '' } })); })), true, '空壳不认');
var many = { luciole: BOARD_TAG, acts: [], steps: [] };
for (var i = 0; i < 30; i++) { many.acts.push({ name: 'a' + i, rounds: 5000 }); many.steps.push({ text: 's' + i }); }
b = unpackBoard(JSON.stringify(many));
eq([b.acts.length, b.steps.length, b.acts[0].rounds], [ACT_MAX, STEP_MAX, 999], '超量截到上限，轮数夹住');

// 5. 分镜搬家：导入
function target() {
  ab = { locked: false, outline: '旧大纲', acts: [blankAct('旧幕', '', '', '', 'hand')], current_idx: 0, finished: true };
  sb = { on: false, wish: '旧愿望', steps: [blankStep('旧步', '旧事', 'hand')], cursor: 0, served: 1, used: true, finished: true };
  mb = { on: false, premise: '旧底稿', interval: 4, scenes: [{ name: '走过的一处' }] };
  logs = []; veilLogs = []; mistLogs = []; toasts = []; renders = 0; cleared = 0;
}
target(); secret = ''; st = freshStory();
eq(importBoard(unpackBoard(packed)), true, '导入成功');
eq([ab.acts.length, ab.acts[1].name, ab.acts[1].rounds, ab.acts[0].source, ab.current_idx, ab.finished, ab.outline],
  [2, '误会', 8, 'hand', -1, false, '先相爱，再误会'], '幕本换掉，进度归零，大纲跟着来');
eq([sb.steps.length, sb.steps[0].name, sb.cursor, sb.served, sb.used, sb.finished, sb.wish],
  [2, '山脚', -1, 0, false, false, '去登山'], '步骤换掉，进度归零');
eq(ab.acts[0].id !== b.acts[0].id && /^act_/.test(ab.acts[0].id), true, '导入的幕拿到新 id');
eq([renders, /2 幕、2 步/.test(logs[0]), toasts[0][1]], [1, true, 'success'], '重画一次，留日志，报成功');

target();
eq(importBoard(unpackBoard(JSON.stringify({ luciole: BOARD_TAG, steps: [{ name: '', text: '只有步骤' }] }))), true, '只带步骤的包');
eq([ab.acts[0].name, ab.outline, sb.steps[0].name, sb.steps[0].text], ['旧幕', '旧大纲', '第 1 步', '只有步骤'], '没带的那一半不动；没名字的步骤补上名字');

target(); ab.locked = true;
eq(importBoard(unpackBoard(packed)), false, '已开演：不让导幕本');
eq([ab.acts[0].name, sb.steps[0].name], ['旧幕', '旧步'], '拒掉时一样都不动');
target(); sb.on = true;
eq(importBoard(unpackBoard(packed)), false, '步骤正在推进：不让导');
target(); ab.locked = true;
eq(importBoard(unpackBoard(JSON.stringify({ luciole: BOARD_TAG, steps: [{ text: '一步' }] }))), true, '已开演但包里只有步骤：可以导');

// 导入的「不准」和步骤正文是原样给演员看的：撞上本聊天的秘密要拦
target(); secret = '她其实是狐狸精，顶替了沈家小姐'; st = freshStory();
var leaky = { luciole: BOARD_TAG,
  acts: [{ name: '一', forbid: '不准发现她其实是狐狸精' }, { name: '二', forbid: '不准先低头' }],
  steps: [{ name: 'a', text: '有人说她其实是狐狸精顶替的' }, { name: 'b', text: '下雨了' }] };
eq(importBoard(unpackBoard(JSON.stringify(leaky))), true, '撞秘密的包：照样导入');
eq([ab.acts.length, ab.acts[0].forbid, ab.acts[1].forbid], [2, '', '不准先低头'], '撞了的「不准」清空，幕留着');
eq([sb.steps.length, sb.steps[0].text], [1, '下雨了'], '撞了的步骤整步跳过');
eq([/2 处/.test(logs.join('|')), toasts[0][1]], [true, 'warning'], '拦了几处说清楚，提示是警告不是成功');
secret = '';

// 5b. 文字闸：「演什么」和幕名也是原样给演员看的（v3.12 之前只查「不准」）
secret = '她其实是狐狸精，顶替了沈家小姐的身份'; st = freshStory();
eq(actLeak({ name: '重逢', play: '他们在庙会上重逢', forbid: '不准先低头' }), null, '干净的一幕：放行');
eq(!!actLeak({ name: '重逢', play: '这一段她其实是狐狸精，顶替了沈家小姐这件事开始露馅', forbid: '' }), true, '「演什么」把秘密那句话抄进来：拦');
eq(!!actLeak({ name: '她其实是狐狸精，顶替者', play: '甜', forbid: '' }), true, '写进幕名：拦');
eq(actLeak({ name: '重逢', play: '沈家小姐的身份文书被翻了出来', forbid: '' }), null, '正文只对上七个字（公开设定里的词）：不拦');
eq(!!actLeak({ name: '重逢', play: '甜', forbid: '不准说她是狐狸精，顶替的' }), true, '「不准」是短句，六个字对上就拦');
eq(sceneLeak({ name: '庙', env: '香火很旺', cast: '', rules: '' }), null, '干净的环境卡：放行');
eq(!!sceneLeak({ name: '庙', env: '', cast: '有人在议论她其实是狐狸精，顶替了谁', rules: '' }), true, '环境卡「在场」带了秘密：拦');
target();
eq(importBoard(unpackBoard(JSON.stringify({ luciole: BOARD_TAG, acts: [{ name: '她其实是狐狸精，顶替者', play: '这一段她其实是狐狸精，顶替了沈家小姐', forbid: '不准先低头' }] }))), true, '导入的幕也过这道闸');
eq([ab.acts[0].name, ab.acts[0].play, ab.acts[0].forbid], ['第 1 幕', '', '不准先低头'], '撞了的幕名换成序号、「演什么」清空，干净的那栏留着');
secret = '';

// 5c. 搬家：第一幕和第三幕
secret = '她并非将军府的亲生小姐，二十年前生母把她托付至此';
var src = { status: 'lit', hidden_secret: secret, banned_words: ['亲生', '生母'],
  config: { kind: 'case', run_mode: 'smart', order_mode: 'tiered', intensity: 'clear', interval: 7, total_rounds: 80, clue_count: 3, author_mode: true },
  clues: [{ id: 'c1', text: '旧账里有一笔没写用途的银子', used: true, delivered_count: 2, fired_round: 3 }, { id: 'c2', text: '她的袖口多缝了一道暗线', used: false, delivered_count: 0 }],
  clock: { round: 24, cursor: 1, active_id: 'c2' }, verdict: { answer: '是老周', oneline: '用电记录对不上', made_at: 'x' },
  habits: { speech: ['话说一半会停'], tone: ['对长辈客气得过分'], habits: ['进屋先看门'], at: 'x' } };
var srcMist = { on: true, premise: '无限流，每处一张规则表', interval: 6, scenes: [{ name: 'x' }] };
packed = packBoard(null, null, src, srcMist);
eq(packed.indexOf('"used"') < 0 && packed.indexOf('fired_round') < 0 && packed.indexOf('"round"') < 0 && packed.indexOf('scenes') < 0, true, '第一、三幕的包同样不带进度和足迹');
b = unpackBoard(packed);
eq([b.veil.secret === secret, b.veil.banned, b.veil.kind, b.veil.run_mode, b.veil.order_mode, b.veil.intensity, b.veil.interval, b.veil.total_rounds, b.veil.clues.length, b.veil.answer, b.veil.habits.habits[0], b.mist.premise, b.mist.interval, b.acts.length],
  [true, ['亲生', '生母'], 'case', 'smart', 'tiered', 'clear', 7, 80, 2, '是老周', '进屋先看门', '无限流，每处一张规则表', 6, 0], '秘密、禁词、玩法配置、线索、谜底、习性单、世界底稿都在');
// v3.13：雨只搬口味，不搬雨迹
var srcRain = { on: true, taste: '多来点修罗场', tones: ['狗血', '搞笑'], every: 2, s_round: 9, drops: [{ name: '未婚妻上门', text: 'x', seed: 'y' }], active: { name: '停电', text: 'z' } };
var rp = packBoard(null, null, null, null, srcRain);
eq(rp.indexOf('未婚妻') < 0 && rp.indexOf('停电') < 0 && rp.indexOf('s_round') < 0, true, '雨的包不带雨迹、台上那场和轮数');
b = unpackBoard(rp);
eq([b.rain.taste, b.rain.tones, b.rain.every, b.acts.length, b.mist], ['多来点修罗场', ['狗血', '搞笑'], 2, 0, null], '只带了雨的口味的包也认');
eq(unpackBoard(JSON.stringify({ luciole: BOARD_TAG, rain: { taste: 'x', tones: 'no', every: 999 } })).rain, { taste: 'x', tones: [], own: [], every: 99, dice: false }, '雨的口味乱写：夹回合法值');
// v3.18：骰子跟着口味一起搬
eq(unpackBoard(packBoard(null, null, null, null, { taste: '', tones: ['狗血'], every: 3, dice: true })).rain.dice, true, '骰子开着：搬家带上');
eq(unpackBoard(JSON.stringify({ luciole: BOARD_TAG, rain: { taste: 'x', dice: 'yes' } })).rain.dice, false, '骰子那一栏乱写：当没开');
target(); st = freshStory(); rbk = { on: false, taste: '旧的', tones: ['虐心'], every: 5, drops: [{ name: '老雨' }] }; mistLogs = [];
eq(importBoard(unpackBoard(JSON.stringify({ luciole: BOARD_TAG, rain: { taste: '新的', tones: ['搞笑', '不存在的调子'], every: 2 } }))), true, '导入雨的口味');
eq([rbk.taste, rbk.tones, rbk.every, rbk.drops.length, /导入雨的口味/.test(mistLogs[0])], ['新的', ['搞笑'], 2, 1, true], '口味换掉、不认识的调子丢掉、雨迹不动、记进雾林日志');
// v3.14 自拟预设仓：搬家按「名字 + 说明」带，不带 id
depot = [{ id: 'rp_a', name: '修仙', text: '秘境、天劫' }, { id: 'rp_b', name: '甜甜恋爱', text: '' }, { id: 'rp_c', name: '没勾的', text: '不该被带走' }];
rp = packBoard(null, null, null, null, { taste: '', tones: ['狗血', 'rp_a', 'rp_b', 'rp_没了'], every: 3 });
eq([rp.indexOf('rp_a') < 0, rp.indexOf('不该被带走') < 0], [true, true], '自拟的签打包：不带 id，没勾的不带');
b = unpackBoard(rp);
eq([b.rain.tones, b.rain.own], [['狗血'], [{ name: '修仙', text: '秘境、天劫' }, { name: '甜甜恋爱', text: '' }]], '包里：内置的带名字，自拟的带名字和说明');
eq(unpackBoard(JSON.stringify({ luciole: BOARD_TAG, rain: { own: [{ name: '只有自拟' }, { name: '  ' }, 'x', { text: '没名字' }] } })).rain.own, [{ name: '只有自拟', text: '' }], '只带了自拟签的包也认；乱写的条目丢掉');
target(); st = freshStory(); mistLogs = [];
depot = [{ id: 'rp_x', name: '修仙', text: '我这边自己写的说明' }]; depotSeq = 0;
rbk = { on: false, taste: '', tones: [], every: 3, drops: [] };
eq(importBoard(b), true, '导入带自拟签的包');
eq([depot.length, depot[0].text, depot[1].name, rbk.tones, /自拟预设仓多了 1 个/.test(mistLogs[0])], [2, '我这边自己写的说明', '甜甜恋爱', ['狗血', 'rp_x', 'rp_1'], true],
  '仓里有同名的就用现成的（不覆盖你写的说明），没有的存一个新的；这个聊天都勾上');
eq(importBoard(unpackBoard(JSON.stringify({ luciole: BOARD_TAG, rain: { taste: 'x', own: [{ name: '狗血', text: '撞内置名' }] } }))), true, '包里的自拟签撞了内置名：跳过它，别的照常导入');
eq([depot.length, rbk.tones], [2, []], '撞名的没进仓');
rbk = null; depot = []; mistLogs = [];
src.config.run_mode = 'supervise';
eq(unpackBoard(packBoard(null, null, src, null)).veil.clues.length, 0, 'AI 监督的线索是 God 现场写的，不当备料搬走');
src.config.run_mode = 'smart';
b = unpackBoard(JSON.stringify({ luciole: BOARD_TAG, veil: { secret: 'x', kind: '乱写', run_mode: 'hack', order_mode: 1, intensity: null, interval: -5, total_rounds: 1e9, clues: ['a', 3, '', ' b '], banned: 'no', habits: { speech: [null, '好'] } } }));
eq([b.veil.kind, b.veil.run_mode, b.veil.order_mode, b.veil.intensity, b.veil.interval, b.veil.total_rounds, b.veil.clues, b.veil.banned, b.veil.habits.speech, b.veil.habits.tone],
  ['secret', 'uniform', 'sequential', 'standard', 1, 9999, ['a', 'b'], [], ['好'], []], '包里乱写的配置夹回合法值，不是字符串的条目丢掉');

target(); secret = ''; st = freshStory(); st.clock = { round: 9 }; st.reveal_at = 'x';
eq(importBoard(unpackBoard(packed)), true, '导入第一幕 + 第三幕');
eq([st.hidden_secret === src.hidden_secret, st.banned_words, st.status, st.config.kind, st.config.run_mode, st.config.interval, st.config.clue_count, st.clues.length, st.clues[0].used, st.clues[0].delivered_count, /^clue_/.test(st.clues[0].id), st.clock.round, st.clock.active_id, st.reveal_at, st.verdict.answer, st.habits.tone[0], cleared],
  [true, ['亲生', '生母'], 'compiled', 'case', 'smart', 7, 2, 2, false, 0, true, 0, null, null, '是老周', '对长辈客气得过分', 1], '第一幕落账：线索回到没发过，轮钟归零，注入清掉，状态是「已备好」');
eq([mb.premise, mb.interval, mb.scenes.length, ab.acts[0].name, sb.steps[0].name], ['无限流，每处一张规则表', 6, 1, '旧幕', '旧步'], '世界底稿换掉、足迹不动；包里没带第二幕，第二幕不动');
eq([/导入第一幕/.test(veilLogs[0]), /导入世界底稿/.test(mistLogs[0])], [true, true], '各记各的日志');

// 包是文本，谁都能改：导入的线索和手写的过同一道安检
target(); st = freshStory();
var dirty = JSON.parse(packed);
dirty.veil.clues = ['干净的一条', '这条带了禁词：她的生母来过', '这条有残留宏 {{user}}', '这条抄了秘密：她并非将军府的亲生小姐，二十年前生母把她托付至此'];
dirty.veil.habits.habits = ['进屋先看门', '像狐狸一样警觉'];
eq(importBoard(unpackBoard(JSON.stringify(dirty))), true, '被改过的包：照样导入');
eq([st.clues.length, st.clues[0].text, st.habits.habits, toasts[0][1], /4 处/.test(veilLogs.join('|'))], [1, '干净的一条', ['进屋先看门'], 'warning', true], '带禁词、带宏、抄秘密的线索和没过审的习性都拦在外面，并说清拦了几处');

// 现在不能导：要么全进，要么一样都不动
target(); st = freshStory(); st.status = 'lit'; st.hidden_secret = '原来的秘密';
eq(importBoard(unpackBoard(packed)), false, '线索正点亮着：不让导第一幕');
eq([st.hidden_secret, mb.premise], ['原来的秘密', '旧底稿'], '拒掉时同一个包里的第三幕也不动');
target(); st = freshStory(); mb.on = true;
eq(importBoard(unpackBoard(packed)), false, '人还在林中：不让导世界底稿');
eq(st.hidden_secret, '', '拒掉时同一个包里的第一幕也不动');
target(); st = freshStory(); compileState.running = true;
eq(importBoard(unpackBoard(packed)), false, '正在编译：不让导第一幕'); compileState.running = false;
target(); st = freshStory(); ab.locked = true;
var both = JSON.parse(packed); both.acts = [{ name: '新幕', play: 'x' }];
eq(importBoard(unpackBoard(JSON.stringify(both))), false, '包里有幕但已开演：整包拒掉');
eq(st.hidden_secret, '', '第一幕没有被先写进去一半');
secret = '';

// 6. 报错上墙
alerts = { veil: null, act: null, mist: null };
noteAlert('veil', '第 3 轮：线索上台'); eq(liveAlert('veil'), null, '普通日志不上墙');
noteAlert('veil', '⚠ 撞了秘密，已拦下'); eq(liveAlert('veil'), null, '警告不上墙（当场已经弹过提示）');
noteAlert('act', '✗ 切星失败：上游超时'); eq(liveAlert('act').msg, '切星失败：上游超时', '✗ 开头的上墙，去掉前缀');
eq([liveAlert('veil'), liveAlert('mist')], [null, null], '只记在它自己那一页');
noteAlert('act', '✗ 又失败了'); eq(liveAlert('act').msg, '又失败了', '只留最近一条');
now += ALERT_TTL_MS + 1; eq([liveAlert('act'), alerts.act], [null, null], '过一刻钟自动撤');

// 7. 浮标状态
function calm() {
  on = true; alerts = { veil: null, act: null, mist: null, dome: null };
  compileState.running = habitsState.running = splitState.running = stepSplitState.running = false;
  planFlight = pilotFlight = mistFlight = rainFlight = bumpFlight = null; st = freshStory();
}
calm(); eq(floaterState(), 'idle', '什么都没挂：灯灭着');
st = null; eq(floaterState(), 'idle', '没开聊天：灯灭着');
calm(); st.status = 'lit'; eq(floaterState(), 'lit', '线索点亮：灯亮');
calm(); st.act_book = { locked: true, finished: false }; eq(floaterState(), 'lit', '幕本开演：灯亮');
st.act_book.finished = true; eq(floaterState(), 'idle', '幕本走完：灯灭');
calm(); st.step_book = { on: true }; eq(floaterState(), 'lit', '步骤推进：灯亮');
calm(); st.mist_book = { on: true }; eq(floaterState(), 'lit', '罩开着：灯亮');
calm(); noteAlert('dome', '✗ God 这一步没走成'); eq(floaterState(), 'alert', '萤火之罩那一页的报错也上浮标');
calm(); st.rain_book = { on: true }; eq(floaterState(), 'lit', '雨在下：灯亮');
calm(); rainFlight = {}; eq(floaterState(), 'busy', 'God 在写雨也算干活');
calm(); st.bump_book = { on: true }; eq(floaterState(), 'lit', '在山路上：灯亮');
calm(); bumpFlight = {}; eq(floaterState(), 'busy', 'God 在看要不要加坎也算干活');
calm(); st.status = 'lit'; compileState.running = true; eq(floaterState(), 'busy', '干活压过亮灯');
calm(); pilotFlight = {}; eq(floaterState(), 'busy', '领航员在路上也算干活');
calm(); mistFlight = {}; noteAlert('mist', '✗ God 没回来'); eq(floaterState(), 'alert', '报错压过干活');
on = false; eq(floaterState(), 'off', '拉闸压过一切');

// 8. 演员此刻耳边
st = freshStory(); st.config.author_mode = true; air = {};
var rows = onAirRows(st);
eq([rows.length, rows.map(function (r) { return r.name; }).join(' '), rows.filter(function (r) { return r.on; }).length], [7, '崎岖 剧情雨 剧情步骤 线索 随身须知 幕本 此刻所在', 0], '七条通道按离回复的远近排，什么都没挂时全空');
air[INJECT_KEY] = { text: '【线索】旧账里有一笔银子', depth: 1 }; air[INJECT_KEY_ACT] = { text: '【本段设定】重逢', depth: 2 }; air[INJECT_KEY_STEP] = { text: '   ', depth: 0 };
rows = onAirRows(st);
eq([rows[2].on, rows[3].on, rows[3].text, rows[3].depth, rows[5].on, rows[5].depth], [false, true, '【线索】旧账里有一笔银子', 1, true, 2], '挂着的原样列出来；只有空白的算空');
st.config.author_mode = false; rows = onAirRows(st);
eq([rows[3].on, rows[3].hidden, rows[3].text.indexOf('银子') < 0, /盲玩/.test(rows[3].text), rows[5].text], [true, true, true, true, '【本段设定】重逢'], '盲玩模式：线索那一格只说「有一条」，不露原文；别的通道照常');
eq(onAirRows(null).length, 7, '没开聊天也不炸');
// v3.13 剧情雨：盲淋时这一场落下之前，耳边这一格也不剧透；落过了就不用再藏
st.config.author_mode = true; air[INJECT_KEY_RAIN] = { text: '【剧情雨】未婚妻上门', depth: 0 };
st.rain_book = { on: true, blind: false, used: false }; rows = onAirRows(st);
eq([rows[1].on, rows[1].hidden, rows[1].text], [true, false, '【剧情雨】未婚妻上门'], '不盲淋：雨那一格原样列出来');
st.rain_book.blind = true; rows = onAirRows(st);
eq([rows[1].hidden, rows[1].text.indexOf('未婚妻') < 0, /盲淋/.test(rows[1].text)], [true, true, true], '盲淋且还没落下：只说「有一场」');
st.rain_book.used = true; rows = onAirRows(st);
eq([rows[1].hidden, rows[1].text], [false, '【剧情雨】未婚妻上门'], '盲淋但已经落过：正文里都演出来了，不再藏');
air[INJECT_KEY_BUMP] = { text: '【眼前的一道坎】桥断了', depth: 0 }; rows = onAirRows(st);
eq([rows[0].name, rows[0].on, rows[0].text], ['崎岖', true, '【眼前的一道坎】桥断了'], '坎那一格原样列出来，排在最靠近回复的位置');
delete air[INJECT_KEY_BUMP];
delete air[INJECT_KEY_RAIN]; delete st.rain_book;

// 9. 删楼之后问不问
st = freshStory(); eq(floorNoteFor(st), null, '什么都没跑：删楼不打扰');
eq(floorNoteFor(null), null, '没开聊天：不打扰');
st.status = 'lit'; st.clock = { round: 0 }; eq(floorNoteFor(st), null, '刚点亮还在第 0 轮：没什么可退');
function note(veil, step, rain, bump, dome) { return { veil: !!veil, step: !!step, rain: rain || null, bump: bump || null, dome: dome || null }; }
st.clock.round = 5; eq(floorNoteFor(st), note(1, 0), '线索在走：问要不要回拨');
st.step_book = { on: true, cursor: 0 }; eq(floorNoteFor(st), note(1, 0), '步骤还在第一步：没有上一步可退');
st.step_book.cursor = 2; eq(floorNoteFor(st), note(1, 1), '两样都在走：两个都问');
st.status = 'compiled'; eq(floorNoteFor(st), note(0, 1), '只有步骤在走：只问步骤');
st.step_book.on = false; eq(floorNoteFor(st), null, '步骤停了：不问');
st.act_book = { locked: true }; st.mist_book = { on: true, scenes: [], events: [], current_idx: -1 }; eq(floorNoteFor(st), null, '幕本只是轮数多记一轮；罩里没落过手：不打扰');

// 9b. 删楼提示跟上雨、坎和罩（v3.19）——它们都占一个回复位，删掉那一轮重发，账上记着「落过」，正文里却没有这件事了
function slot(active, used, list) { return { a: active || null, u: !!used, l: list || [] }; }
var bk = slot({ name: '台上的' }, false, [{ name: '旧的' }]);
eq([redoPeek(bk, 'a', 'u', 'l'), redoSlot(bk, 'a', 'u', 'l')], [null, null], '台上那场还没落过：没什么可重来的，账上的旧场不动');
eq(bk.l.length, 1, '也没有把旧的那场拽回来');
bk = slot({ name: '台上的' }, true, [{ name: '旧的' }]);
eq(redoPeek(bk, 'a', 'u', 'l').name, '台上的', '台上那场已经随被删的回复落过：重来的是它');
eq([redoSlot(bk, 'a', 'u', 'l').name, bk.u, bk.a.name, bk.l.length], ['台上的', false, '台上的', 1], '当它没落过：原地不动，只把「落过」拨回去');
bk = slot(null, false, [{ name: '更早' }, { name: '最近' }]);
eq(redoPeek(bk, 'a', 'u', 'l').name, '最近', '台上空着：重来的是最近记进账的那一场');
eq([bk.l.length, bk.a], [2, null], 'peek 只看不动');
eq([redoSlot(bk, 'a', 'u', 'l').name, bk.a.name, bk.u, bk.l.length, bk.l[0].name], ['最近', '最近', false, 1, '更早'], '请回台上，从账上划掉，更早的不动');
eq([redoSlot(slot(null, false, []), 'a', 'u', 'l'), redoPeek(null, 'a', 'u', 'l')], [null, null], '账是空的 / 账本都没有：没有可重来的');

st = freshStory(); st.clock = { round: 0 };
st.rain_book = { on: true, active: { name: '债主上门' }, used: true, drops: [] };
eq(floorNoteFor(st), note(0, 0, '债主上门'), '雨在下、这一场落过：问要不要重下，按钮上写着是哪一场');
st.rain_book.used = false; eq(floorNoteFor(st), null, '这一场还没落：不问');
st.rain_book = { on: true, active: null, used: false, drops: [{ name: '第一场' }, { name: '认错了人' }] };
eq(floorNoteFor(st).rain, '认错了人', '台上空着：问的是最近落过的那一场');
st.rain_book.on = false; eq(floorNoteFor(st), null, '雨停着：不问');
st.rain_book.on = true; st.bump_book = { on: true, active: { name: '  ' }, used: true, bumps: [] };
eq(floorNoteFor(st), note(0, 0, '认错了人', '这一道'), '雨和坎都在：两个都问；没名字的坎给个叫法');
st.mist_book = { on: true, current_idx: 0, scenes: [{ name: '夜班列车' }], event: null, event_used: false, events: [{ name: '车票', kind: '线索', scene: '夜班列车' }] };
eq(floorNoteFor(st), note(0, 0, null, null, '车票'), '罩开着：雨和坎歇着不问，只问罩里那一手');
st.mist_book.events[0].scene = '白色候车厅';
eq(floorNoteFor(st), null, '上一手是在上一处落的，已经换了地方：不请回来');
st.mist_book.event = { name: '停电', kind: '变故', scene: '夜班列车' }; st.mist_book.event_used = true;
eq(floorNoteFor(st).dome, '停电', '台上那一手落过了：问它（不管它记的是哪一处）');
st.mist_book.on = false; st.mist_book.event = null;
eq([floorNoteFor(st).rain, floorNoteFor(st).dome], ['认错了人', null], '收罩之后：雨和坎回来，罩不问');

// 酒馆的「重新生成」也会发删楼事件（先删上一条回复再重写）——那不是玩家在删楼
eq([isRegenDelete(1000, 1000), isRegenDelete(1000, 1400), isRegenDelete(1000, 5999)], [true, true, true], '重新生成起飞后紧跟着的删楼：算它自己的');
eq([isRegenDelete(0, 1400), isRegenDelete(1000, 6000), isRegenDelete(1000, 999999), isRegenDelete(2000, 1000)], [false, false, false, false], '没重新生成过、或者早过期了：是玩家真删楼');

// 10. 接着想下一段
sb = { wish: '男女主去登山', steps: [{ name: '山脚' }, { name: '' }, { name: '突降大雨' }] };
var w = stepContinueWish(sb);
eq([isContinueWish(w), w.indexOf('「男女主去登山」') > 0, w.indexOf('山脚 → 突降大雨') > 0, /别重演/.test(w), /从现场此刻/.test(w)], [true, true, true, true, true], '替玩家写好：接着哪段、哪些演过别重演、从现场往下长');
sb.wish_base = '男女主去登山'; sb.wish = w; sb.steps = [{ name: '下山' }, { name: '客栈' }];
var w2 = stepContinueWish(sb);
eq([w2.indexOf('【续】', 1) < 0, w2.indexOf('「男女主去登山」') > 0, w2.indexOf('下山 → 客栈') > 0, w2.indexOf('山脚') < 0], [true, true, true, true], '一续再续：不把上一句「续」套进去，只列刚演完的这一段');
eq(isContinueWish(stepContinueWish({ wish: '【续】上一句', steps: [] })) && stepContinueWish({ wish: '【续】上一句', steps: [] }).indexOf('上一段戏') > 0, true, '找不到亲手写的那句：就说「上一段戏」');
eq([isContinueWish('男女主去登山'), isContinueWish(''), isContinueWish(null)], [false, false, false], '普通愿望不被认成续写');

// 12. 开局默认（v3.19）：只存旋钮，不存内容
var full = { status: 'lit', hidden_secret: '绝密', banned_words: ['禁'], clues: [{ text: 'x' }],
  config: { run_mode: 'smart', kind: 'case', order_mode: 'tiered', intensity: 'clear', interval: 7, total_rounds: 80, clue_count: 12, author_mode: false, prompt_preset: 'p1' },
  act_book: { pilot: 'clock', default_rounds: 6, pilot_min: 2, outline: '大纲', acts: [{ name: 'a' }], locked: true },
  step_book: { want: 4, per_step: 2, link: 'fresh', wish: '想玩的', steps: [{ text: 't' }], on: false },
  rain_book: { tones: ['狗血', 'own_1'], every: 2, blind: true, dice: true, taste: '写给 God 的', drops: [{ name: 'd' }], on: true },
  bump_book: { level: 'steep', every: 3, note: '别动猫', bumps: [], on: false },
  mist_book: { interval: 5, case_on: true, premise: '底稿', casefile: { truth: '真相' }, scenes: [], on: false } };
var dflt = defaultsFrom(full);
eq(Object.keys(dflt).sort(), ['act', 'bump', 'dome', 'rain', 'step', 'veil'], '六本账都抽到了');
eq([dflt.veil.run_mode, dflt.veil.interval, dflt.veil.author_mode, dflt.act.pilot, dflt.step.link, dflt.rain.tones, dflt.rain.dice, dflt.bump.level, dflt.dome.case_on],
  ['smart', 7, false, 'clock', 'fresh', ['狗血', 'own_1'], true, 'steep', true], '旋钮都在');
var dump = JSON.stringify(dflt);
eq(['绝密', '大纲', '想玩的', '写给 God 的', '别动猫', '底稿', '真相', 'p1', '禁'].filter(function (w) { return dump.indexOf(w) >= 0; }), [], '秘密、禁词、大纲、想玩的、写给 God 的话、底稿、案卷、提示词预设：一个字不带');
dflt.rain.tones.push('改了'); eq(full.rain_book.tones.length, 2, '存的是副本，改它不动原来的账本');
eq(defaultsFrom(null), null, '没开聊天：没东西可存');
eq(defaultsFrom({ config: {} }), null, '什么旋钮都没有：不存一个空壳');

var blankRain = { tones: [], every: 3, blind: false, dice: false, taste: '', drops: [], on: false };
eq(applyDefaultsTo('rain', blankRain, defaultsFrom(full)), 4, '套到一本新账上：四个旋钮');
eq([blankRain.tones, blankRain.every, blankRain.blind, blankRain.dice, blankRain.taste, blankRain.on], [['狗血', 'own_1'], 2, true, true, '', false], '旋钮拨过去了；内容和「开没开」不碰');
blankRain.tones.push('x'); eq(defaultsFrom(full).rain.tones.length, 2, '套过去的也是副本');
var blankCfg = { run_mode: 'uniform', kind: 'secret', order_mode: 'sequential', intensity: 'standard', interval: 10, total_rounds: 100, clue_count: 10, author_mode: true, prompt_preset: '' };
applyDefaultsTo('veil', blankCfg, defaultsFrom(full));
eq([blankCfg.run_mode, blankCfg.interval, blankCfg.clue_count, blankCfg.author_mode, blankCfg.prompt_preset], ['smart', 7, 12, false, ''], '第一幕的配置套上了，提示词预设不跟');
// 设置是能被改坏的：错类型的值不该弄坏一本新账本
var bad = { rain: { tones: 'oops', every: '3', blind: 1, dice: null, evil: 'x' }, bump: { level: { a: 1 }, every: NaN } };
var r2 = { tones: [], every: 3, blind: false, dice: false }, b2 = { level: 'standard', every: 1 };
eq([applyDefaultsTo('rain', r2, bad), applyDefaultsTo('bump', b2, bad), r2, b2], [0, 0, { tones: [], every: 3, blind: false, dice: false }, { level: 'standard', every: 1 }], '错类型的一样都不写，不认识的字段不带');
eq([applyDefaultsTo('rain', r2, null), applyDefaultsTo('nope', r2, dflt), applyDefaultsTo('rain', null, dflt)], [0, 0, 0], '没存过 / 不认识的账 / 没有账本：不动');
eq(cleanDefaultValue(['a', 1, null, 'b', {}]), ['a', 'b'], '口味签只留字符串');

var sum = defaultsSummary(defaultsFrom(full));
eq([sum.length, /查一桩案子 · 智能调度 · 每 7 轮一条 · 共 80 轮 · 力度清晰 · 盲玩/.test(sum[0]), /轮钟翻页/.test(sum[1]), /另起一段/.test(sum[2]), /每 2 轮一场 · 勾了 2 个口味签 · 掷骰子定调子 · 盲淋/.test(sum[3]), /绝壁 · 每 3 轮看一眼/.test(sum[4]), /每 5 轮看一眼 · 藏一桩案子/.test(sum[5])],
  [6, true, true, true, true, true, true], '存着什么，用人话念得出来');
eq(defaultsSummary(null), [], '没存过：没话可念');
eq(defaultsBusy(full), { veil: 1, act: 1, rain: 1 }, '「套到这个聊天」：正点亮 / 开演 / 下着雨的那几样不碰');
eq(defaultsBusy(null), {}, '没开聊天：没有在跑的');

// 13. 诊断包（v3.19）：能贴出去的字
eq([hostOf('https://api2.example.com/v1'), hostOf('api.example.com/v1/chat'), hostOf('https://user:sk-123@relay.example.com:8443/v1?key=abc'), hostOf(''), hostOf(null)],
  ['api2.example.com', 'api.example.com', 'relay.example.com:8443', '', ''], '地址只留主机名：路径、查询串、夹在里面的账号密码都不留');
eq(scrubSecrets('日志：撞上了第一幕的秘密（顶替了沈家小姐），已拦下。', ['她其实是狐狸精，顶替了沈家小姐的身份']), '日志：撞上了第一幕的秘密（███████），已拦下。', '和秘密连续五个字对得上的地方涂黑');
eq(scrubSecrets('沈家的小姐来了', ['她其实是狐狸精，顶替了沈家小姐的身份']), '沈家的小姐来了', '只对上四个字：不涂');
eq(scrubSecrets('她 其实是\n狐狸精 来了', ['她其实是\n狐狸精，顶替']), '█ ███\n███ 来了', '被空格、换行隔开抄进来的也认得出；空白本身不动');
eq(scrubSecrets('原样', []), '原样', '没有秘密：原样');
eq(scrubSecrets('原样', ['', null, '短']), '原样', '秘密太短凑不出五个字：原样');
eq(scrubSecrets('constructor toString', ['constructor']), '███████████ toString', '秘密里是 constructor 这种词也不出岔子');
eq([clip('  abc  ', 10), clip('abcdefghij', 4)], ['abc', 'abcd…（后略 6 字）'], '长段截短并说明略了多少');
eq(logTail([{ t: '2026-12-10T08:01:02.000Z', msg: 'a' }, { t: '2026-12-10T08:01:03.000Z', msg: 'b' }, { t: '2026-12-10T08:01:04.000Z', msg: 'c' }], 2), ['08:01:03 b', '08:01:04 c'], '日志只取尾巴，旧到新');
eq(logTail(null, 5), [], '没有日志也不炸');

var SECRET = '她其实是狐狸精，顶替了沈家小姐的身份', TRUTH = '凶手是乘务员，用的是那把备用钥匙', BRIEF = 'user 的真身是一只修行三百年的狐狸';
var dst = { status: 'lit', hidden_secret: SECRET, banned_words: ['狐狸', '顶替'],
  config: { kind: 'secret', run_mode: 'smart', author_mode: true, interval: 10 },
  clues: [{ id: 'c1', text: '线索原文甲：袖口多缝了一道暗线', used: true }, { id: 'c2', text: '线索原文乙', used: false }], clock: { round: 24, active_id: 'c2' },
  log: [{ t: '2026-12-10T08:00:00.000Z', msg: '⚠ 第 2 幕的「不准」撞上了第一幕的秘密（顶替了沈家小姐），已拦下未保存。' }],
  act_book: { locked: true, finished: false, pilot: 'pilot', s_round: 9, current_idx: 0, brief: BRIEF, pilot_verdict: { done: false, reason: '她还没上车' },
    acts: [{ name: '重逢', play: '他们在庙会上重逢', forbid: '不准先低头', done: '他认出了她' }], ledger: [{ t: '2026-12-10T08:00:01.000Z', msg: '第 0 轮：开演' }] },
  step_book: { on: true, finished: false, cursor: 0, link: 'follow', wish: '去登山', steps: [{ name: '山脚', text: '野莓熟了' }] },
  rain_book: { on: true, every: 3, s_round: 5, tones: ['狗血'], dice: true, blind: false, taste: '想看修罗场', active: { name: '债主上门', tone: '狗血', text: '有人挺着肚子敲门' }, used: true, planned: null,
    drops: [{ name: '认错了人', tone: '啼笑皆非', text: '他把她认成了旧相识', seed: '那位旧相识其实也在城里', round: 2 }] },
  bump_book: { on: true, level: 'steep', every: 1, s_round: 5, note: '别动那只猫', last_look: { round: 4, pass: false, note: '上一轮和解得太轻巧' }, active: null, used: false,
    bumps: [{ name: '车坏了', text: '车在半路抛锚', why: '太顺', price: '得有人走回去求助', round: 3 }] },
  mist_book: { on: false, interval: 3, s_round: 7, current_idx: 0, premise: '无限流，每处一张规则表', case_on: true, case_revealed: false,
    casefile: { title: '夜班列车失踪案', truth: TRUTH, oneline: '乘务员用备用钥匙开了门', evidence: [{ text: '备用钥匙上有新鲜的划痕' }, { text: '乘务员的排班表被涂改过' }] },
    scenes: [{ name: '夜班列车', env: '窗外没有风景', cast: '乘务员', rules: '不要离座', exit: '找出假规则' }], event: null, event_used: false, planned: null,
    events: [{ kind: '线索', name: '钥匙', text: '有人发现备用钥匙上有新鲜的划痕', round: 6, scene: '夜班列车' }], ledger: [{ t: '2026-12-10T08:00:02.000Z', msg: '入罩' }] },
  sky_ledger: [{ t: '2026-12-10T08:00:03.000Z', msg: '第 5 轮：🌧「债主上门」贴上了' }] };
var snap = { version: '9.9.9', at: '2026-12-10T08:30:00.000Z', ua: 'Mozilla/5.0 (iPhone)', on: true, page: 'mist', depth: 1,
  caps: { readback: true, deleted: true, genstart: true, slash: true },
  conns: [{ name: '编译（帷幕沙漏）', host: 'api2.example.com', model: 'big-model', key: true, tavern: false, fallback: '' }, { name: '领航员（星星点灯）', host: '', model: '', key: false, tavern: false, fallback: '复用切星连接' }, { name: '切星（星星点灯）', host: 'x', model: 'y', key: true, tavern: true, fallback: '' }],
  st: dst,
  air: [{ name: '剧情雨', depth: 0, on: true, text: '【这一场雨】有人挺着肚子敲门', redact: '' }, { name: '线索', depth: 1, on: false, text: '', redact: '' },
    { name: '随身须知', depth: 1, on: true, text: '', redact: '须知正文不外带，18 字' }, { name: '幕本', depth: 2, on: true, text: '【本段设定】重逢——其实她是狐狸精，顶替了沈家小姐', redact: '' }],
  preset: { name: '我的预设', changed: [{ title: '剧情雨 God 提示词', text: '你是 God，往狠里写。' }] },
  usage: [{ role: 'God（迷雾山雨）', n: 6, fail: 1, sent: 91000, got: 2400 }],
  secrets: [SECRET, BRIEF, TRUTH, '乘务员用备用钥匙开了门', '备用钥匙上有新鲜的划痕', '乘务员的排班表被涂改过'] };
var dx = diagText(snap);
eq(/^【小萤火诊断包】v9\.9\.9 · 2026-12-10T08:30:00/.test(dx), true, '开头报版本和时间');
eq(['sk-', SECRET, '顶替了沈家小姐', TRUTH, '备用钥匙', BRIEF, '修行三百年', '线索原文甲', '线索原文乙', '夜班列车失踪案', '排班表被涂改'].filter(function (w) { return dx.indexOf(w) >= 0; }), [],
  '不带出去的：秘密、案卷真相与证据、案名、须知正文、线索原文——连日志和耳边里夹带的那几截也涂掉了');
eq([/秘密 18 字 · 禁词 2 个 · 线索 2 条（已送 1，越过 0，台上 1）/.test(dx), /案卷：有（证据 2 条，没揭底；内容不外带）/.test(dx), /须知正文不外带，18 字/.test(dx)], [true, true, true], '只报字数和条数');
eq([/api2\.example\.com · big-model · 密钥已填/.test(dx), /领航员（星星点灯）：（没填，复用切星连接）/.test(dx), /切星（星星点灯）：用酒馆当前连接/.test(dx)], [true, true, true], '连接：主机名、模型、密钥填没填');
eq([/领航员上一判：NOT_YET · 她还没上车/.test(dx), /God 上一眼（第 4 轮）：出坎 · 上一轮和解得太轻巧/.test(dx), /「车坏了」车在半路抛锚｜为什么出：太顺｜怎样算过：得有人走回去求助/.test(dx), /「认错了人」〔啼笑皆非〕他把她认成了旧相识｜后手：那位旧相识其实也在城里/.test(dx), /台上：「债主上门」〔狗血〕有人挺着肚子敲门（已落过）/.test(dx)],
  [true, true, true, true, true], '调提示词要看的都在：领航员的判词、God 上一眼、坎的来由和判据、雨的后手、台上那一场');
eq([/〔剧情雨 · 深度 0〕\n【这一场雨】有人挺着肚子敲门/.test(dx), dx.indexOf('〔线索 ·') < 0, /〔改过：剧情雨 God 提示词〕\n你是 God，往狠里写。/.test(dx), /God（迷雾山雨）：6 次（1 次失败）/.test(dx)], [true, true, true, true], '耳边只列挂着的；改过的提示词附全文；记账也在');
eq([/—— 帷幕日志（最近 1 条，旧 → 新） ——/.test(dx), /—— 迷雾山雨日志/.test(dx), /—— 罩内日志/.test(dx), /撞上了第一幕的秘密（█+），已拦下未保存/.test(dx)], [true, true, true, true], '四本日志的尾巴都在，日志里夹带的那截秘密是黑的');
dst.rain_book.blind = true; dst.rain_book.used = false; dst.rain_book.planned = { drop: { name: '备着的', text: '还没亮出来的一场' } };
dx = diagText(snap);
eq([dx.indexOf('有人挺着肚子敲门（') < 0, dx.indexOf('还没亮出来的一场') < 0, /台上：有一场（盲淋，还没落下，不外带）/.test(dx), /备着：有一场（盲淋，不外带）/.test(dx)], [true, true, true, true], '盲淋：台上没落的和备着的那一场不外带');
eq(/（没有打开聊天）/.test(diagText({ version: '1', at: 'x', ua: '', on: false, page: 'veil', depth: 1, caps: {}, conns: [], st: null, air: [], preset: { name: '', changed: [] }, usage: [], secrets: [] })), true, '没开聊天也打得出来');
var huge = JSON.parse(JSON.stringify(snap)); huge.preset.changed = [];
for (var hi = 0; hi < 40; hi++) huge.preset.changed.push({ title: '格' + hi, text: new Array(4200).join('字') });
eq([diagText(huge).length <= DIAG_TOTAL_MAX + 30, /太长，后面截掉了/.test(diagText(huge))], [true, true], '整包有上限，截了会说');

// 14. 装成按钮（v3.19.1）：命令 → 酒馆的快速回复
eq(qrPicks(null), ['lc-panel', 'lc-step-next', 'lc-rain', 'lc-bump', 'lc-dome'], '没存过勾选：默认是玩的时候最常点的五颗');
eq(qrPicks({ qr: ['lc-rain', 'lc-brief', '不存在的', 'lc-panel'] }), ['lc-panel', 'lc-rain', 'lc-brief'], '存过的勾选：只认表里还有的，按表的顺序排');
eq(qrPicks({ qr: [] }), [], '一条都没勾就是一条都没有，不偷偷补默认');
var btns = qrButtons(['lc-rain', 'lc-panel']);
eq(btns, [{ label: '面板', message: '/lc-panel', title: '小萤火 · 打开 / 关上小萤火面板' }, { label: '下雨', message: '/lc-rain', title: '小萤火 · 剧情雨：现在下一场' }], '按钮：短名、命令、说明');
var labels = LC_COMMANDS.map(function (c) { return c[3]; });
eq([labels.length, labels.filter(function (l, i) { return labels.indexOf(l) !== i; }), labels.filter(function (l) { return !l || l.length > 4; })], [14, [], []], '十四颗按钮的短名各不相同，都不超过四个字');
var file = qrSetFile(qrPicks(null));
eq([Number.isInteger(file.version), typeof file.name, Array.isArray(file.qrList), file.qrList.length, file.idIndex], [true, 'string', true, 14, 14], '文件过得了酒馆导入时的检查（version 是整数、name 是字符串、qrList 是数组）');
eq(file.qrList.filter(function (q) { return !q.isHidden; }).map(function (q) { return q.label; }), ['面板', '下一步', '下雨', '加坎', '落一手'], '文件里十四条都在，默认五颗露着，其余标成隐藏');
eq(file.qrList.every(function (q) { return q.message.indexOf('/lc-') === 0 && q.preventAutoExecute === true && !q.executeOnStartup && !q.executeOnUser && !q.executeOnAi && !q.executeOnChatChange && !q.executeBeforeGeneration && Array.isArray(q.contextList); }), true, '每一条都只是一条命令：不自动执行，不挂任何触发');
eq(file.qrList.map(function (q) { return q.id; }).join(), '1,2,3,4,5,6,7,8,9,10,11,12,13,14', '编号不重');
if (process.argv.indexOf('--write-qr') >= 0) { fs.writeFileSync(QR_FILE, JSON.stringify(file, null, 2) + '\n'); console.log('已写出 ' + QR_FILE); }
eq(fs.existsSync(QR_FILE) ? JSON.parse(fs.readFileSync(QR_FILE, 'utf8')) : null, file, '仓库里的 Luciole-QuickReply.json 和命令表对得上（改了表就 node t-ux.js --write-qr 重新生成）');

// 假的 quickReplyApi：照酒馆的行为写——建集合、往集合里加、按编号删、挂进全局
function fakeQr(opts) {
  var sets = {}, global = [], calls = [], nextId = 1;
  var api = {
    settings: { isEnabled: !(opts && opts.off) },
    getSetByName: function (n) { return sets[n]; },
    createSet: function (n, props) { calls.push('createSet:' + n); sets[n] = { name: n, qrList: [], props: props }; return Promise.resolve(sets[n]); },
    createQuickReply: function (n, label, props) { if (!sets[n]) throw new Error('no set'); var q = { id: nextId++, label: label, message: props.message, title: props.title }; sets[n].qrList.push(q); return q; },
    deleteQuickReply: function (n, id) { var l = sets[n].qrList; for (var i = 0; i < l.length; i++) if (l[i].id === id) { l.splice(i, 1); return; } throw new Error('no qr ' + id); },
    listGlobalSets: function () { return global.slice(); },
    addGlobalSet: function (n) { calls.push('addGlobal:' + n); global.push(n); }
  };
  return { api: api, sets: sets, global: global, calls: calls };
}
window.quickReplyApi = null;
eq(qrApi(), null, '酒馆没给接口：认得出来');
window.quickReplyApi = { createSet: function () {} };
eq(qrApi(), null, '接口不全（老版本）：也当没有');
var fq = fakeQr(), fq2 = fakeQr({ off: true }), fq3 = fakeQr();
var qrChain = Promise.resolve().then(function () {
  window.quickReplyApi = null;
  return installQuickReplies(['lc-rain']).then(function () { return 'ok'; }, function (e) { return e.message; });
}).then(function (msg) {
  eq(msg, 'NOAPI', '没有接口：不硬来，交给面板去指路导入文件');
  window.quickReplyApi = fq.api;
  return installQuickReplies([]).then(function () { return 'ok'; }, function (e) { return e.message; });
}).then(function (msg) {
  eq([/先勾上至少一条/.test(msg), Object.keys(fq.sets).length], [true, 0], '一条都没勾：不装，也不留下一个空集合');
  return installQuickReplies(['lc-panel', 'lc-rain', 'lc-bump']);
}).then(function (r) {
  eq([r, fq.sets['小萤火'].qrList.map(function (q) { return q.label + '=' + q.message; }), fq.global, fq.calls], [{ n: 3, enabled: true, fresh: true }, ['面板=/lc-panel', '下雨=/lc-rain', '加坎=/lc-bump'], ['小萤火'], ['createSet:小萤火', 'addGlobal:小萤火']], '第一次装：建集合、放三颗按钮、挂进全局');
  eq(fq.sets['小萤火'].props, { disableSend: false, placeBeforeInput: false, injectInput: false }, '集合是「点了就执行」的那种，不是把命令塞进输入框');
  var same = fq.sets['小萤火'];
  return installQuickReplies(['lc-dome']).then(function (r2) {
    eq([r2, fq.sets['小萤火'] === same, same.qrList.map(function (q) { return q.label; }), fq.global, fq.calls.length], [{ n: 1, enabled: true, fresh: false }, true, ['落一手'], ['小萤火'], 2], '再装一次：原地换按钮——集合还是那一个，不重建、不在全局里挂第二遍、旧按钮清干净');
  });
}).then(function () {
  window.quickReplyApi = fq2.api;
  return installQuickReplies(['lc-rain']);
}).then(function (r) {
  eq([r.n, r.enabled, fq2.api.settings.isEnabled], [1, false, false], '酒馆的快速回复总开关关着：照装，如实报「关着」，不替玩家去拨那个开关');
  window.quickReplyApi = fq3.api; fq3.global.push('小萤火'); fq3.sets['小萤火'] = { name: '小萤火', qrList: [{ id: 91, label: '我自己加的' }] };
  return installQuickReplies(['lc-rain']);
}).then(function (r) {
  eq([fq3.sets['小萤火'].qrList.map(function (q) { return q.label; }), fq3.global, fq3.calls], [['下雨'], ['小萤火'], []], '集合已经在全局里：不再挂一遍；里面原有的按钮换掉（面板会先问）');
  window.quickReplyApi = null;
});

// 11. 记账
eq([usageRole('api', ''), usageRole(undefined, ''), usageRole('act_api', '切星'), usageRole('api2', '小萤火'), usageRole('api2', 'God'), usageRole('api3', '领航员'), usageRole('mist_api', '雨'), usageRole('mist_api', '坎'), usageRole('dome_api', 'God')],
  ['编译 / 习性单', '编译 / 习性单', '切星 / 想步骤', '调度员', 'God（帷幕）', '领航员', 'God（剧情雨）', 'God（崎岖）', 'God（萤火之罩）'], '角色名按走哪条连接定：同一条连接上的活记在同一行');
eq([kchars(0), kchars(999), kchars(1000), kchars(12345)], ['0 字', '999 字', '1 千字', '12.3 千字'], '字数的读法');
st = freshStory(); chatTok = 'A';
eq(usageRows(st), [], '没调过：空');
var passthrough = tally('调度员', 'sys', 'usr!', Promise.resolve('回话'));
eq([st.usage['调度员'].n, st.usage['调度员'].sent, st.usage['调度员'].got], [1, 7, 0], '起飞就记一次、记发出多少字');
st = null; eq(tally('调度员', 'a', 'b', Promise.resolve('x')) instanceof Promise, true, '没开聊天：不记账，原样放行');
st = freshStory();
var chain = passthrough.then(function (r) {
  eq(r, '回话', '记账不改回话');
  return tally('领航员', 's', 'u', Promise.resolve('DONE 她上了车'));
}).then(function () {
  eq([st.usage['领航员'].n, st.usage['领航员'].got, st.usage['领航员'].fail], [1, 9, 0], '落地记收回多少字');
  return tally('领航员', 's', 'u', Promise.reject(new Error('HTTP 502'))).then(function () { return 'no'; }, function (e) { return e.message; });
}).then(function (msg) {
  eq([msg, st.usage['领航员'].n, st.usage['领航员'].fail], ['HTTP 502', 2, 1], '失败记一笔失败，错误原样抛出去');
  var other = freshStory(), mine = st;
  var p = tally('God（雾林）', 's', 'u', new Promise(function (res) { setTimeout(function () { res('一整张环境卡'); }, 5); }));
  chatTok = 'B'; st = other;                       // 起飞后换了聊天
  return p.then(function () { eq([mine.usage['God（雾林）'].n, mine.usage['God（雾林）'].got, other.usage], [1, 0, undefined], '中途换了聊天：落地那一半不记，也不写到新聊天的账上'); st = mine; chatTok = 'A'; });
}).then(function () {
  st.usage['编译 / 习性单'] = { n: 3, fail: 0, sent: 9000, got: 4000 }; st.usage['自定义角色'] = { n: 1, fail: 0, sent: 1, got: 1 }; st.usage['空的'] = { n: 0 };
  eq(usageRows(st).map(function (r) { return r.role + '×' + r.n; }), ['编译 / 习性单×3', '领航员×2', 'God（雾林）×1', '自定义角色×1'], '按固定顺序列，没见过的角色排后面，零次的不列');
});

Promise.all([chain, qrChain]).then(function () {
  Date.now = realNow;
  console.log(fails ? ('\n' + fails + ' FAILED') : '\nALL PASS');
  process.exit(fails ? 1 : 0);
}).catch(function (e) { console.error(e); process.exit(2); });
