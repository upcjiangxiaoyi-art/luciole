// 萤火之罩（前身迷雾森林）流程测试：从 index.js 抠出真实函数，只把账本、注入、日志、API 换成假的。
// 代码里这一块仍叫 mist（旧名），新加的东西用 dome 前缀。跑法：node t-mist.js
var fs = require('fs'), path = require('path');
var src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
function grab(name) {
  // 按缩进切：函数都在 IIFE 里以 4 空格缩进声明，收在第一个顶格 4 空格的 } 处。
  var lines = src.split('\n');
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('    function ' + name + '(') === 0) {
      for (var k = i + 1; k < lines.length; k++) if (/^    }\s*$/.test(lines[k])) return lines.slice(i, k + 1).join('\n');
    }
  }
  throw new Error('no fn ' + name);
}
function grabVar(name) {
  var lines = src.split('\n');
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('    var ' + name + ' = ') === 0) {
      for (var k = i; k < lines.length; k++) if (/;\s*(\/\/.*)?$/.test(lines[k]) && (k === i || /^    \S/.test(lines[k]))) return lines.slice(i, k + 1).join('\n');
    }
  }
  throw new Error('no var ' + name);
}
var fns = ['trim', 'peek', 'clamp', 'isObject', 'isArray', 'uid', 'hasResidualMacro', 'recoverJsonObject', 'extractFromJsonText', 'assertNotUpstreamRefusal',
  'guardedFragment', 'forbidLeakCheck', 'sceneLeak',
  'blankMistBook', 'domeOn', 'currentScene', 'mistStayed', 'mistSceneText', 'domeCaseLeak', 'domeSceneCaseLeak', 'mistInjectScene',
  'domeEventText', 'domeEventLeak', 'domeInjectEvent', 'domeCaseText', 'mistUserPrompt', 'parseDomeEvent', 'parseMistVerdict', 'parseDomeCase',
  'mistGatherMaterials', 'retireDomeEvent', 'stageDomeEvent', 'enterScene', 'domeGodCall', 'askMistGod', 'domeCasePrompt', 'domeHushSky',
  'mistEnter', 'mistNext', 'domeAct', 'domeSkipEvent', 'domeReveal', 'domeCaseDrop', 'mistLeave', 'mistReset',
  'mistOnUserMessage', 'mistOnAiMessage', 'mistOnChatChanged', 'redoPeek', 'redoSlot', 'domeRedoPeek', 'domeRedo'];
var code = ['MIST_DEFAULT_INTERVAL', 'MIST_MAX_SCENES', 'MIST_FIELD_MAX', 'DOME_EVENT_MAX', 'DOME_EVENT_KEEP', 'DOME_KINDS', 'DOME_CASE_WINDOW', 'MIST_COOLDOWN', 'DOME_EVENT_TRAILER'].map(grabVar).join('\n')
  + '\n' + fns.map(grab).join('\n');
var logs = [], skyLogs = [], toasts = [], injected = '', evInjected = '', apiCalls = [], apiReply, chatTok = 'A', on = true;
var PROSE_LEAK_WINDOW = 8, secret = '';   // 第一幕的秘密：环境卡和每一手都不许原样带出来
var book, storyObj, mistFlight = null;
var skyCalls = [];   // 雨和坎被叫去「撤下 / 贴回」的记录
function mistBook() { return book; }
function mistLog(m) { logs.push(m); }
function skyLog(m) { skyLogs.push(m); }
function saveStory() {}
function renderMistPanel() {}
function toast(m) { toasts.push(m); }
function mistInject(t) { injected = on ? t : ''; }
function mistClearInjection() { injected = ''; }
function domeInject(t) { evInjected = on ? t : ''; }
function domeClearInjection() { evInjected = ''; }
function rainClearInjection() { skyCalls.push('rain-clear'); }
function bumpClearInjection() { skyCalls.push('bump-clear'); }
function rainInjectActive() { skyCalls.push('rain-restore'); }
function bumpInjectActive() { skyCalls.push('bump-restore'); }
function isOn() { return on; }
function chatToken() { return chatTok; }
function chatChangedSince(t) { return t && chatTok && t !== chatTok; }
function recentStoryText() { return { text: '正文……' }; }
function characterCardText() { return '角色卡'; }
function userPersonaText() { return '人设'; }
function readCharacterWorldBooks() { return Promise.resolve({ text: '世界书' }); }
function story() { return storyObj; }
function buildPrompt(slot) { return 'sys:' + slot; }
function powerGate() { return !on; }
function readFormIntoSettings() {}
var $ = function () { return { val: function () { return ''; } }; };
// God 的长回话管道。v3.17 起萤火之罩走自己的连接（dome_api），不再和迷雾山雨页的雨、坎共用。
function callGodApi(label, sys, user, opts) {
  apiCalls.push({ label: label, sys: sys, user: user, opts: opts || {} });
  var r = typeof apiReply === 'function' ? apiReply(sys, user) : apiReply;
  return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
}
// v3.16：读料保险丝是全局常量，从真文件里取，不在测试里另写一份
eval(src.match(/^    var READ_FUSE = .*$/m)[0]);
eval(code);

var fails = 0;
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) { fails++; console.log('✗', msg, '\n   got', JSON.stringify(a), '\n   want', JSON.stringify(b)); } else console.log('✓', msg); }
function why(fn) { try { fn(); return null; } catch (e) { return e.message; } }
function scene(n, extra) { return JSON.stringify({ move: 'scene', recap: extra || '', scene: { name: n, env: '白墙，消毒水味', cast: '值班护士小周，在填表', rules: '不要走进 3 楼；熄灯后不要回应敲门', exit: '找到出口并离开' } }); }
function hand(kind, name, text) { return JSON.stringify({ move: 'event', event: { kind: kind, name: name, text: text || '护士站的登记簿被人翻到了三天前那一页，那一页的右下角缺了一块。' } }); }
var CASE = JSON.stringify({ title: '当票失窃案', hook: '沈记当铺昨夜丢了一张十年前的当票，少东家请你们查。',
  truth: '当票是账房先生老周自己拿走的。十年前他替东家做过一笔假账，那张当票背面记着真正的数目；他怕少东家翻旧账，趁夜取走烧在了后院的井台边。表面上指向新来的伙计阿福，因为那晚只有他值夜。',
  evidence: ['柜台抽屉的锁没有撬痕：是用钥匙开的', '后院井台边有一小堆没烧尽的纸灰，纸质发黄', '阿福那晚在前厅打瞌睡，更夫可以作证（会被误读成他擅离职守）', '老周的袖口有一点新蹭上的烟灰', '十年前的总账有一页是后补的，墨色不同', '钥匙只有三把：少东家、老周、已故的老东家'],
  oneline: '当票是老周自己拿走烧掉的，他怕十年前的假账被翻出来。' });
function fresh() { book = blankMistBook(); storyObj = { mist_book: book, hidden_secret: secret }; logs = []; skyLogs = []; toasts = []; apiCalls = []; injected = ''; evInjected = ''; mistFlight = null; chatTok = 'A'; on = true; skyCalls = []; }
function round() { mistOnUserMessage(); mistOnAiMessage(); }

// ---------- 1. 解析：God 的三种回话 ----------
fresh();
var v = parseMistVerdict(scene('夜班医院'));
eq([!!v.scene, v.scene.name, v.recap, !!v.event], [true, '夜班医院', '', false], '换一处：{move:scene}');
eq(parseMistVerdict(JSON.stringify({ recap: 'x', scene: { name: '候车厅', env: '白' } })).scene.name, '候车厅', '旧格式（没有 move）照样认成换处');
eq(parseMistVerdict('HOLD').hold, true, 'HOLD');
eq(parseMistVerdict('**HOLD**\n棋走得动').hold, true, '加粗 HOLD');
v = parseMistVerdict(hand('线索', '缺角的登记簿'));
eq([!!v.event, v.event.kind, v.event.name, v.event.text.indexOf('登记簿') > 0, /^dome_/.test(v.event.id), !!v.scene], [true, '线索', '缺角的登记簿', true, true, false], '落一手：{move:event}');
eq(parseMistVerdict(JSON.stringify({ event: { kind: '一场灾难', name: '塌了', text: '走廊尽头的天花板塌下来一块。' } })).event.kind, '灾难', '没写 move 但只有 event：认成落手；kind 里带「灾难」就归到灾难');
eq(parseMistVerdict(hand('惊喜', 'x', '门自己开了。')).event.kind, '变故', '认不出的 kind 归到变故');
eq(parseMistVerdict(JSON.stringify({ move: 'event', event: { text: '灯灭了。' } })).event.name, '一手', '没起名补一个');
eq(parseMistVerdict('```json\n' + scene('候车厅', '活着出来了') + '\n```').recap, '活着出来了', '代码块 + recap');
eq(parseMistVerdict('好的，这是下一处：' + scene('列车')).scene.name, '列车', '前言 + JSON 救援');
eq(/缺「地方」/.test(why(function () { parseMistVerdict(JSON.stringify({ scene: { name: '', env: 'x' } })); })), true, '缺 name 抛错');
eq(/没写正文/.test(why(function () { parseMistVerdict(JSON.stringify({ move: 'event', event: { kind: '线索', name: 'a', text: ' ' } })); })), true, '这一手没写正文：不收');
eq(/没给 event/.test(why(function () { parseMistVerdict(JSON.stringify({ move: 'event' })); })), true, '说要落手却没给');
eq(/酒馆宏/.test(why(function () { parseMistVerdict(JSON.stringify({ scene: { name: 'a', env: '{{user}} 在这', cast: '', rules: '', exit: '' } })); })), true, '环境卡残留宏拦下');
eq(/酒馆宏/.test(why(function () { parseMistVerdict(hand('变故', 'a', '{{char}} 的门被敲响了')); })), true, '这一手残留宏拦下');
eq(/不是 HOLD 也不是合法 JSON/.test(why(function () { parseMistVerdict('嗯……'); })), true, '胡话抛错');
eq(/上游拦截/.test(why(function () { parseMistVerdict('prompt could not be submitted'); })), true, '上游拦截识别');

// 第一幕的秘密：环境卡公开四栏和每一手都不许原样带出来
secret = '她其实是狐狸精，顶替了沈家小姐的身份'; storyObj.hidden_secret = secret;
function card(o) { return JSON.stringify({ scene: { name: o.name || '狐仙庙', env: o.env || '香火很旺', cast: o.cast || '', rules: o.rules || '', exit: o.exit || '' } }); }
eq(/和第一幕秘密重合/.test(why(function () { parseMistVerdict(card({ env: '墙上有人刻了字：她其实是狐狸精，顶替了沈家小姐。' })); })), true, 'God 的牌把秘密写进「环境」：安检拦下');
eq(why(function () { parseMistVerdict(card({ exit: '认出她其实是狐狸精，顶替了沈家小姐的身份' })); }), null, '「出口条件」不进演员上下文，不查');
eq(/和第一幕秘密重合/.test(why(function () { parseMistVerdict(hand('线索', '墙上的字', '墙上有人刻了字：她其实是狐狸精。')); })), true, '这一手把秘密带出来：也拦');
secret = ''; storyObj.hidden_secret = '';

// ---------- 2. 落到演员耳边的字：比别处硬 ----------
v = parseMistVerdict(scene('夜班医院'));
var txt = mistSceneText(v.scene);
eq([txt.indexOf('【萤火之罩 · 此刻所在】') === 0, txt.indexOf('找到出口') < 0, txt.indexOf('夜班医院') > 0, txt.indexOf('规矩：') > 0], [true, true, true, true], '环境卡：公开四栏进注入，出口条件不进');
eq([/规矩是硬的/.test(txt), /没有例外/.test(txt), /不因为谁为难就让路/.test(txt), /不要让谁恰好知道出路/.test(txt)], [true, true, true, true], '环境卡后面跟的话：这是 God 的领域，规矩是硬的');
var e1 = parseMistVerdict(hand('线索', '缺角的登记簿')).event;
txt = domeEventText(e1);
eq([txt.indexOf('【萤火之罩 · 这一手 · 此刻落下】') === 0, txt.indexOf('缺角的登记簿　（线索）') > 0, /必须实实在在地发生/.test(txt), /不要解释它意味着什么/.test(txt), /只给了事件，没给反应/.test(txt)], [true, true, true, true, true], '线索：必须发生；只呈现不解释；反应由演员演');
txt = domeEventText({ kind: '灾难', name: '塌方', text: '走廊塌了。' });
eq([/它是真的危险/.test(txt), /不许一句话脱险/.test(txt), /不要解释它意味着什么/.test(txt)], [true, true, false], '灾难：换成灾难那一句，不许一句话脱险');
txt = domeEventText({ kind: '变故', name: '门锁了', text: '门从外面锁上了。' });
eq(/不要淡化它/.test(txt), true, '变故：不许淡化、不许当场化解');
txt = domeEventText({ kind: '揭底', name: '真相大白', text: '是老周。' });
eq([txt.indexOf('【萤火之罩 · 真相 · 此刻落下】') === 0, /被说破、被摊开/.test(txt), /不要反转/.test(txt), txt.indexOf('（揭底）') < 0], [true, true, true, true], '揭底那一手：让真相在场上说破，不反转');

// ---------- 3. 案卷 ----------
var cf = parseDomeCase(CASE);
eq([cf.title, cf.evidence.length, cf.oneline.indexOf('老周') > 0, cf.truth.indexOf('假账') > 0], ['当票失窃案', 6, true, true], '案卷五样都收下');
eq(parseDomeCase('```json\n' + CASE + '\n```').title, '当票失窃案', '代码块里的案卷');
eq(parseDomeCase(JSON.stringify({ 'case': JSON.parse(CASE) })).evidence.length, 6, '套了一层 case 也认');
eq(/没有真相/.test(why(function () { parseDomeCase(JSON.stringify({ title: 'x', evidence: ['a', 'b', 'c'] })); })), true, '没写真相：不收（无解的案子不开局）');
eq(/证据链太短/.test(why(function () { parseDomeCase(JSON.stringify({ truth: '是他', evidence: ['a', 'b'] })); })), true, '证据链不到三条：不收');
eq(parseDomeCase(JSON.stringify({ truth: '是老周干的，因为假账', evidence: ['a', { text: 'b' }, 'c', '', 3] })).evidence, ['a', 'b', 'c'], '证据链里的杂项清掉；没写 oneline 就取真相开头');
// 案卷的真相不许原样进公开的字
fresh(); book.casefile = cf;
eq(/案卷的真相原样写进了公开的栏里/.test(why(function () { parseMistVerdict(card({ cast: '账房老周在柜台后。当票是账房先生老周自己拿走的。' })); })), true, 'God 把真相抄进「在场」：安检拦下');
eq(/案卷的真相原样写出来了/.test(why(function () { parseMistVerdict(hand('线索', '井台', '有人看见老周趁夜取走烧在了后院的井台边。')); })), true, '线索里把真相原样抄出来：拦下');
eq(why(function () { parseMistVerdict(hand('线索', '纸灰', '后院井台边有一小堆没烧尽的纸灰，纸质发黄。')); }), null, '证据本身可以公开——拦的是真相那一段，不是证据');
eq(why(function () { parseMistVerdict(card({ cast: '账房先生老周，在对账；伙计阿福，在扫地', exit: '指认老周自己拿走了当票' })); }), null, '案卷里的人名公开出现不算泄底；出口条件不查');
injected = '原来挂着的'; logs = [];
mistInjectScene({ name: '当铺', env: '柜台上贴着告示：当票是账房先生老周自己拿走的。', cast: '', rules: '' });
eq([injected, /把案卷的真相带出来了/.test(logs[0])], ['', true], '手改环境卡改出了真相：挂之前再查一遍，空着不挂');

// ---------- 4. God 的请求 ----------
fresh(); book.on = true; book.premise = '民国探案';
book.scenes = [{ id: 'x', name: '前厅', env: 'e', cast: 'c', rules: 'r', exit: '问过更夫', recap: '更夫说阿福一夜没动', entered_round: 0, left_round: 3 }, { id: 'y', name: '后院', env: 'e2', cast: 'c2', rules: 'r2', exit: '找到纸灰', entered_round: 3 }];
book.current_idx = 1; book.s_round = 5; book.entered_round = 3;
book.events = [{ kind: '线索', name: '没撬痕的锁', text: '抽屉的锁完好。', round: 2, scene: '前厅' }];
book.event = { kind: '变故', name: '老周来了', text: '老周端着茶进了后院。', round: 5, scene: '后院' }; book.event_used = true;
var mats = { card: '卡', persona: '人设', world: '书', story: '正文' };
var up = mistUserPrompt(book, mats, currentScene(book), '正文', 'check');
eq(['【世界底稿（只有你看得到）】\n民国探案', '【user 的人设】\n人设', '出口条件（只有你看得到）：找到纸灰', '已在此处 2 轮', '1. 前厅——更夫说阿福一夜没动'].map(function (x) { return up.indexOf(x) >= 0; }).indexOf(false), -1, '底稿、人设、此刻所在（含出口条件）、走过的地方都给 God');
eq([up.indexOf('1. 第 2 轮 · 〔线索〕没撬痕的锁（在「前厅」）：抽屉的锁完好。') > 0, up.indexOf('2. 第 5 轮 · 〔变故〕老周来了') > 0], [true, true], '落过的手也给它：不重复，能接着走');
eq([up.indexOf('→ 换一处') > 0, up.indexOf('→ 落一手') > 0, up.indexOf('只输出 HOLD') > 0, up.indexOf('上一手还没被接住，就别急着再落') > 0], [true, true, true, true], '例行一眼：三选一，写明什么时候用哪样');
eq(up.indexOf('【案卷') < 0, true, '没有案卷就没有那一栏');
book.casefile = cf;
up = mistUserPrompt(book, mats, currentScene(book), '正文', 'check');
eq([up.indexOf('【案卷（只有你看得到；玩家和两位主角都不知道）】') > 0, up.indexOf('真相：当票是账房先生老周自己拿走的') > 0, up.indexOf('  2. 后院井台边有一小堆没烧尽的纸灰') > 0, up.indexOf('发过的不重发，由浅入深，一次只给一条') > 0], [true, true, true, true], '有案卷：真相和证据链给 God，并要它一条条发');
book.case_revealed = true;
eq(mistUserPrompt(book, mats, currentScene(book), '正文', 'check').indexOf('玩家已经揭底') > 0, true, '揭底之后告诉 God 不要再放线索');
book.case_revealed = false;
eq([/不可 HOLD，不可落手/.test(mistUserPrompt(book, mats, null, '', 'first')), /把案由摆上台面/.test(mistUserPrompt(book, mats, null, '', 'first'))], [true, true], '入罩：只许布第一处；有案卷就把案由摆上台面');
eq(/只能「换一处」/.test(mistUserPrompt(book, mats, currentScene(book), '', 'force')), true, '你决定走：只许换一处');
eq(/只能「落一手」，不可 HOLD，不可换处/.test(mistUserPrompt(book, mats, currentScene(book), '', 'act')), true, '你点了落一手：只许落手');
book.event_used = false;
eq(mistUserPrompt(book, mats, currentScene(book), '', 'check').indexOf('老周来了') < 0, true, '还没落下的那一手不算落过');

// ---------- 5. 流程 ----------
function run() {
  fresh();
  storyObj.rain_book = { on: true }; storyObj.bump_book = { on: false };
  apiReply = scene('夜班医院');
  mistEnter();
  eq(book.on, true, '入罩置 on');
  eq([skyCalls, /剧情雨先歇着/.test(skyLogs[0])], [['rain-clear', 'bump-clear'], true], '罩一开：雨和坎耳边的撤下，在迷雾山雨日志里说一声（只点名开着的那个）');
  return mistFlight.then(function () {
    eq([book.current_idx, book.scenes.length, apiCalls.length], [0, 1, 1], '入罩布第一处');
    eq([apiCalls[0].opts.profile, apiCalls[0].sys, apiCalls[0].opts.max_tokens >= 1500, apiCalls[0].opts.temperature > 0.5], ['dome_api', 'sys:mist', true, true], '走本页自己的连接（dome_api），token 给够、温度放开');
    eq(injected.indexOf('夜班医院') > 0, true, '第一处当场挂上');
    // 间隔 3：第 1、2 轮不看
    round(); round();
    eq(apiCalls.length, 1, '不到点不看');
    apiReply = 'HOLD';
    round();
    eq(!!mistFlight, true, '第 3 轮：到点，God 看一眼');
    return mistFlight;
  }).then(function () {
    eq([apiCalls.length, book.planned, /棋自己走得动，不动/.test(logs[logs.length - 1]), apiCalls[1].opts.temperature < 0.5], [2, null, true, true], 'HOLD：不动，留痕；判动不动时温度压低');
    mistOnAiMessage();
    eq(apiCalls.length, 2, '同一轮重抽不重看');
    round(); round();
    // 第 6 轮：God 落一手
    apiReply = hand('线索', '缺角的登记簿');
    round();
    return mistFlight;
  }).then(function () {
    eq([apiCalls.length, book.planned && book.planned.event && book.planned.event.name, book.event, evInjected, book.current_idx], [3, '缺角的登记簿', null, '', 0], '落一手：先备着，不当场贴，也不换处');
    eq(/God 备好了一手〔线索〕「缺角的登记簿」/.test(logs[logs.length - 1]), true, '备手留痕');
    mistOnAiMessage();
    eq(apiCalls.length, 3, '备着的时候不再看');
    mistOnUserMessage();
    eq([book.event.name, book.event.round, book.event.scene, book.planned, evInjected.indexOf('【萤火之罩 · 这一手') === 0, injected.indexOf('夜班医院') > 0], ['缺角的登记簿', 7, '夜班医院', null, true, true], '你发言的瞬间：这一手贴上（同步注入），环境卡照旧挂着');
    mistOnUserMessage();
    eq([book.event.name, book.events.length], ['缺角的登记簿', 0], '连发、回复还没来：这一手原地不动，不吞');
    mistOnAiMessage();
    eq(book.event_used, true, '回复落地：落过了');
    mistOnUserMessage();
    eq([book.event, evInjected, book.events.length, book.events[0].name], [null, '', 1, '缺角的登记簿'], '你再发言：这一手退场记账，耳边撤下');
    // God 落一手（你点的）：当场贴上
    apiReply = hand('灾难', '走廊塌了', '走廊尽头的天花板塌下来一块，烟尘里有人在喊。');
    domeAct();
    return mistFlight;
  }).then(function () {
    eq([book.event.kind, book.event.round, evInjected.indexOf('走廊塌了') > 0, /不可换处/.test(apiCalls[apiCalls.length - 1].user)], ['灾难', book.s_round + 1, true, true], '「God 落一手」：不等到点，当场贴上');
    apiReply = scene('不该在这时候换');
    domeAct();
    return mistFlight;
  }).then(function () {
    eq([book.current_idx, book.event.name, /这一步要的是落一手，God 却换了一处/.test(logs[logs.length - 1])], [0, '走廊塌了', true], '你要的是落一手，God 却换处：不收，现场不动');
    apiReply = hand('变故', '新的一手', '灯全灭了。');
    domeAct();
    return mistFlight;
  }).then(function () {
    eq([book.event.name, book.events.length, logs.some(function (l) { return /「走廊塌了」还没落下就被换掉了/.test(l); })], ['新的一手', 1, true], '台上那一手还没落下就被换：不记账');
    domeSkipEvent();
    eq([book.event, evInjected, book.on], [null, '', true], '这一手不要：撤下，罩还开着');
    // 换一处时台上那一手跟着收
    apiReply = hand('线索', '门缝里的纸条', '门缝里塞进来一张对折的纸条。');
    domeAct();
    return mistFlight;
  }).then(function () {
    mistOnAiMessage();
    eq(book.event_used, true, '（那一手落过了）');
    apiReply = scene('白色候车厅', '两人活着出来了');
    mistNext();
    return mistFlight;
  }).then(function () {
    eq([book.current_idx, book.scenes[1].name, book.event, evInjected, book.events.length, book.scenes[0].recap], [1, '白色候车厅', null, '', 2, '两人活着出来了'], '换一处：上一处结账，台上那一手（已落过）记账后收掉');
    eq(/不可 HOLD，不可落手/.test(apiCalls[apiCalls.length - 1].user), true, '换一处的请求：只许换处');
    apiReply = hand('变故', 'x', '不该落手。');
    mistNext();
    return mistFlight;
  }).then(function () {
    eq([book.current_idx, /这一步要的是一处环境，God 却落了一手/.test(logs[logs.length - 1])], [1, true], '你要换处，God 却落手：不收');
    // 例行一眼判走完：备着，下一条消息换
    round(); round();
    apiReply = scene('夜班列车', '候车厅里睡了一觉');
    round();
    return mistFlight;
  }).then(function () {
    eq([!!(book.planned && book.planned.scene), book.current_idx, injected.indexOf('白色候车厅') > 0], [true, 1, true], '例行一眼判走完：下一处进 planned，当场不换');
    mistOnUserMessage();
    eq([book.current_idx, injected.indexOf('夜班列车') > 0, book.planned], [2, true, null], '下一条玩家消息换处');
    // 切聊天守卫
    apiReply = scene('不该出现的地方');
    mistNext(); chatTok = 'B';
    return mistFlight;
  }).then(function () {
    eq(book.scenes.length, 3, '切聊天后 God 的牌作废');
    chatTok = 'A';
    // 看的时候收罩：落地作废；雨和坎贴回来
    for (var i = 0; i < 3; i++) mistOnUserMessage();
    apiReply = scene('也不该出现');
    mistOnAiMessage();
    skyCalls = []; skyLogs = [];
    mistLeave();
    eq([skyCalls, /剧情雨接着来/.test(skyLogs[0])], [['rain-restore', 'bump-restore'], true], '收罩：雨和坎各自按账本贴回来，说一声');
    return mistFlight;
  }).then(function () {
    eq([book.on, injected, evInjected, book.scenes.length], [false, '', '', 3], '收罩：两条通道都撤，God 的牌作废，足迹保留');
    // 切聊天还原
    book.on = true; injected = ''; book.event = { kind: '线索', name: '留着的一手', text: '桌上有一把钥匙。' };
    mistOnChatChanged();
    eq([injected.indexOf('夜班列车') > 0, evInjected.indexOf('留着的一手') > 0], [true, true], '切回这个聊天：环境卡和台上那一手都还原');
    on = false; mistOnChatChanged();
    eq([injected, evInjected], ['', ''], '总闸关着只清不挂');
    on = true; book.event = null;
    // 出错：日志，不崩
    apiReply = new Error('HTTP 500');
    mistNext();
    return mistFlight;
  }).then(function () {
    eq([/God 这一步没走成：HTTP 500/.test(logs[logs.length - 1]), book.current_idx, book.on], [true, 2, true], '换处出错：留痕，不换处，罩还开着');
    // 重新入罩：轮钟不归零
    book.on = false; var r = book.s_round;
    apiReply = scene('第四处');
    mistEnter();
    eq([book.s_round, /重新入罩/.test(logs[logs.length - 1])], [r, true], '有足迹时重新入罩：轮钟接着数');
    return mistFlight;
  }).then(function () {
    eq(book.scenes.length, 4, '重新入罩布下一处');

    // 入罩没进成：罩自己收回去，不卡死
    fresh(); storyObj.rain_book = { on: true };
    apiReply = new Error('God连接未配置');
    mistEnter();
    return mistFlight;
  }).then(function () {
    eq([book.on, injected, /罩没开成，已经收回去了/.test(logs[logs.length - 1]), skyCalls.indexOf('rain-restore') > 0], [false, '', true, true], '入罩失败：罩收回去（入罩按钮不会一直灰着），雨和坎也放回来');

    // ---------- 探案 ----------
    fresh(); book.case_on = true; book.premise = '民国，当铺';
    apiReply = function (sys) { return sys === 'sys:dome_case' ? CASE : scene('沈记当铺 · 前厅'); };
    mistEnter();
    return mistFlight;
  }).then(function () {
    eq([apiCalls.length, apiCalls[0].sys, apiCalls[1].sys], [2, 'sys:dome_case', 'sys:mist'], '勾了藏案子：入罩先编案卷，再布第一处');
    eq([apiCalls[0].opts.profile, apiCalls[0].user.indexOf('【user 的人设】') > 0, apiCalls[0].user.indexOf('民国，当铺') > 0], ['dome_api', true, true], '编案卷：走本页连接，读底稿、角色卡、人设');
    eq([book.casefile.title, book.case_revealed, book.casefile.evidence.length], ['当票失窃案', false, 6], '案卷存进账本');
    eq([apiCalls[1].user.indexOf('真相：当票是账房先生老周自己拿走的') > 0, apiCalls[1].user.indexOf('把案由摆上台面') > 0], [true, true], '布第一处的请求里带着刚编好的案卷');
    eq([injected.indexOf('沈记当铺') > 0, injected.indexOf('老周自己拿走') < 0, injected.indexOf('假账') < 0], [true, true, true], '演员耳边只有环境卡，案卷一个字不进');
    eq(logs.some(function (l) { return /案卷编好了：「当票失窃案」，证据链 6 条/.test(l); }), true, '编好留痕（日志里不写真相）');
    eq(logs.join('\n').indexOf('老周') < 0, true, '日志里不剧透');
    // 案卷已有：再入罩不重编
    mistLeave();
    var n = apiCalls.length;
    apiReply = function (sys) { return sys === 'sys:dome_case' ? JSON.stringify({ truth: '换了一桩', evidence: ['a', 'b', 'c'] }) : scene('后院'); };
    mistEnter();
    return mistFlight.then(function () {
      eq([apiCalls.length - n, book.casefile.title], [1, '当票失窃案'], '案卷还在：重新入罩不重编，接着查同一桩');
    });
  }).then(function () {
    // 揭底
    domeCaseDrop();
    eq([!!book.casefile, /罩还开着/.test(toasts[toasts.length - 1])], [true, true], '罩开着不许换案子（前面发过的线索会全对不上）');
    domeReveal();
    eq([book.case_revealed, book.event.kind, book.event.text, evInjected.indexOf('【萤火之罩 · 真相 · 此刻落下】') === 0, evInjected.indexOf('当票是老周自己拿走烧掉的') > 0], [true, '揭底', '当票是老周自己拿走烧掉的，他怕十年前的假账被翻出来。', true, true], '揭底：真相的那一句话落到场上（这一手不查案卷——它说的就是真相）');
    var before = book.event.id;
    domeReveal();
    eq(book.event.id, before, '揭过了再点：不重复落');
    mistLeave();
    domeCaseDrop();
    eq([book.casefile, book.case_revealed], [null, false], '收罩之后可以换一桩案子');

    // 编案卷失败：不开局
    fresh(); book.case_on = true;
    apiReply = function (sys) { return sys === 'sys:dome_case' ? JSON.stringify({ title: '没真相', evidence: ['a', 'b', 'c'] }) : scene('不该布出来'); };
    mistEnter();
    return mistFlight;
  }).then(function () {
    eq([apiCalls.length, book.casefile, book.on, book.scenes.length], [1, null, false, 0], '案卷没编成（没写真相）：不布环境，罩收回去');

    // 清空这一局
    fresh(); book.on = true; book.scenes = [{ name: 'a' }]; book.current_idx = 0; book.events = [{ name: 'e' }]; book.casefile = cf; book.premise = '留着'; book.interval = 5; book.case_on = true;
    storyObj.bump_book = { on: true };
    mistReset();
    var nb = storyObj.mist_book;
    eq([nb.scenes.length, nb.events.length, nb.casefile, nb.on, nb.premise, nb.interval, nb.case_on, skyCalls.indexOf('bump-restore') >= 0], [0, 0, null, false, '留着', 5, true, true], '清空这一局：足迹、落过的手、案卷都清，罩收；底稿、间隔、藏案子的勾保留；雨和坎放回来');

    eq([domeOn(), (storyObj.mist_book.on = true, domeOn()), (storyObj = {}, domeOn())], [false, true, false], 'domeOn 只读账本：罩开着才算，没有账本不建账本');

    // 删楼后重落（v3.19）
    on = true; mistFlight = null; secret = '';
    book = blankMistBook(); book.on = true; book.interval = 99; book.s_round = 3;
    book.scenes = [{ id: 's1', name: '夜班列车', env: '窗外没有风景', cast: '', rules: '', exit: '', entered_round: 0 }]; book.current_idx = 0;
    logs = []; toasts = []; evInjected = '';
    stageDomeEvent(book, { id: 'e1', kind: '变故', name: '停电', text: '整节车厢的灯灭了' }, '', 4);
    mistOnUserMessage(); mistOnAiMessage();
    eq([book.event.name, book.event_used], ['停电', true], '这一手随回复落下了');
    domeRedo();
    eq([book.event.name, book.event_used, book.events.length, evInjected.indexOf('整节车厢的灯灭了') >= 0, /重落一次/.test(logs[logs.length - 1])], ['停电', false, 0, true, true], '重落：当它没落过，还贴在耳边，日志留痕');
    mistOnUserMessage();
    eq([book.event && book.event.name, book.events.length], ['停电', 0], '删掉重发的那一条：不退场、不记账');
    mistOnAiMessage(); mistOnUserMessage();
    eq([book.event, book.events.length, book.events[0].scene], [null, 1, '夜班列车'], '这回真落过了才记账');
    domeRedo();
    eq([book.event.name, book.events.length, book.event_used], ['停电', 0, false], '已经记账的那一手：还在同一处，请回台上');
    book.event_used = true; mistOnUserMessage();
    book.scenes.push({ id: 's2', name: '终点站', env: '站台很空', cast: '', rules: '', exit: '', entered_round: 6 }); book.current_idx = 1;
    toasts = []; domeRedo();
    eq([book.event, book.events.length, /没有可以重落/.test(toasts[0])], [null, 1, true], '上一手是在上一处落的，已经换了地方：不请回来');
    book.on = false; toasts = []; domeRedo();
    eq(/罩没开着/.test(toasts[0]), true, '罩收着：不重落');

    console.log(fails ? ('\n' + fails + ' FAILED') : '\nALL PASS');
    process.exit(fails ? 1 : 0);
  });
}
run().catch(function (e) { console.error(e); process.exit(2); });
