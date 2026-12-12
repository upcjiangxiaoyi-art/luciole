// 崎岖测试：从 index.js 抠出真实函数，只把账本、注入、日志、API、读料换成假的。
// 跑法：node t-bump.js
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
function grabVar(name) {
  var lines = src.split('\n');
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('    var ' + name + ' = ') === 0) {
      for (var k = i; k < lines.length; k++) if (/;\s*(\/\/.*)?$/.test(lines[k]) && (k === i || /^    \S/.test(lines[k]))) return lines.slice(i, k + 1).join('\n');
    }
  }
  throw new Error('no var ' + name);
}
var fns = ['trim', 'peek', 'clamp', 'isObject', 'isArray', 'uid', 'hasResidualMacro', 'recoverJsonObject', 'assertNotUpstreamRefusal', 'guardedFragment', 'forbidLeakCheck',
  'blankBumpBook', 'bumpEvery', 'bumpText', 'bumpLeak', 'bumpInjectActive', 'rainTakesNextRound', 'bumpUserPrompt', 'parseBumpVerdict',
  'retireBump', 'stageBump', 'askBumpGod', 'bumpStart', 'bumpNow', 'bumpSkip', 'bumpStop', 'bumpReset',
  'bumpOnUserMessage', 'bumpOnAiMessage', 'bumpOnChatChanged', 'domeOn', 'redoPeek', 'redoSlot', 'bumpRedo'];
var code = ['BUMP_DEFAULT_EVERY', 'BUMP_TEXT_MAX', 'BUMP_KEEP', 'BUMP_LEVELS', 'BUMP_TRAILER'].map(grabVar).join('\n') + '\n' + fns.map(grab).join('\n');

var logs = [], toasts = [], injected = '', apiCalls = [], apiReply, chatTok = 'A', on = true, secret = '';
var book, storyObj, bumpFlight = null, rainFlight = null;
function story() { return storyObj; }
function bumpBook() { return book; }
function bumpLog(m) { logs.push(m); }
function saveStory() {}
function renderBumpPanel() {}
function toast(m) { toasts.push(m); }
function bumpInject(t) { injected = on ? t : ''; }
function bumpClearInjection() { injected = ''; }
function isOn() { return on; }
function chatToken() { return chatTok; }
function chatChangedSince(t) { return t && chatTok && t !== chatTok; }
function rainGatherMaterials() { return Promise.resolve({ card: '卡', persona: '人设', world: '书', digest: '摘要们', recent: '现场', memory: '', premise: '', scene: null }); }
function buildPrompt() { return 'sys'; }
function powerGate() { return !on; }
function readFormIntoSettings() {}
function callGodApi(label, sys, user, opts) {
  apiCalls.push({ label: label, user: user, opts: opts || {} });
  return apiReply instanceof Error ? Promise.reject(apiReply) : Promise.resolve(typeof apiReply === 'function' ? apiReply() : apiReply);
}
eval(code);

var fails = 0;
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) { fails++; console.log('✗', msg, '\n   got', JSON.stringify(a), '\n   want', JSON.stringify(b)); } else console.log('✓', msg); }
function why(fn) { try { fn(); return null; } catch (e) { return e.message; } }
function bump(name, extra) { var o = { why: '难题被一句话解决了', name: name, text: '药箱里只剩一支退烧针。镇上唯一的药铺三天前被封了。', price: '有人为这支针付出点什么' }; for (var k in (extra || {})) o[k] = extra[k]; return JSON.stringify(o); }
function fresh() { book = blankBumpBook(); storyObj = { bump_book: book, hidden_secret: secret }; logs = []; toasts = []; apiCalls = []; injected = ''; bumpFlight = null; rainFlight = null; chatTok = 'A'; on = true; }
function round() { bumpOnUserMessage(); bumpOnAiMessage(); }

// ---------- 1. 裁决解析 ----------
eq(parseBumpVerdict('PASS\n他们还在为那封信吵'), { pass: true, note: '他们还在为那封信吵' }, 'PASS + 一句话理由');
eq(parseBumpVerdict('PASS').pass, true, '光秃秃的 PASS');
eq(parseBumpVerdict('**PASS**\n\n场上的难处还没过去').note, '场上的难处还没过去', '加粗、空行都认');
eq(parseBumpVerdict('pass：还悬着').note, '还悬着', '小写、同一行带理由');
eq(parseBumpVerdict('```\nPASS\n够紧了\n```').pass, true, '代码块里的 PASS');
var v = parseBumpVerdict(bump('药只够一人'));
eq([v.pass, v.bump.name, v.bump.why, v.bump.price, v.bump.text.indexOf('药箱里') === 0, /^bump_/.test(v.bump.id)], [false, '药只够一人', '难题被一句话解决了', '有人为这支针付出点什么', true, true], 'JSON 一道坎');
eq(parseBumpVerdict('好的：' + bump('桥断了') + '\n以上').bump.name, '桥断了', '前言后记 + JSON 救援');
eq(parseBumpVerdict(JSON.stringify({ bump: { text: '一件事' } })).bump.name, '一道坎', '套了一层、没起名：补一个');
eq(parseBumpVerdict(bump('PASSPORT 丢了', { text: '护照不见了' })).bump.name, 'PASSPORT 丢了', '名字里碰巧有 PASS 字样的 JSON 不被误判成放行');
eq(/没写正文/.test(why(function () { parseBumpVerdict(JSON.stringify({ name: 'a', text: ' ' })); })), true, '空正文不收');
eq(/不是 PASS 也不是合法 JSON/.test(why(function () { parseBumpVerdict('嗯……我觉得可以再等等'); })), true, '胡话抛错');
eq(/酒馆宏/.test(why(function () { parseBumpVerdict(bump('a', { text: '{{char}} 的车坏了' })); })), true, '残留宏拦下');
eq(/上游拦截/.test(why(function () { parseBumpVerdict('prompt could not be submitted'); })), true, '上游拦截识别');
secret = '她其实是狐狸精，顶替了沈家小姐的身份'; storyObj = { hidden_secret: secret };
eq(/和第一幕秘密重合/.test(why(function () { parseBumpVerdict(bump('a', { text: '门房不放行：她其实是狐狸精，顶替了别人' })); })), true, '坎里写进了第一幕的秘密：安检拦下');
eq(why(function () { parseBumpVerdict(bump('a', { price: '她其实是狐狸精，顶替了沈家小姐的身份', why: '她其实是狐狸精，顶替了沈家小姐的身份' })); }), null, '判据和「看到了什么」不进演员上下文，不查');
secret = '';

// ---------- 2. 落到演员耳边的字 ----------
var txt = bumpText(v.bump);
eq([txt.indexOf('【眼前的一道坎 · 此刻立起】') === 0, txt.indexOf('药只够一人') > 0, txt.indexOf('药箱里只剩一支退烧针') > 0], [true, true, true], '名字、正文进注入');
eq([txt.indexOf('难题被一句话解决了') < 0, txt.indexOf('有人为这支针付出点什么') < 0], [true, true], 'God 看到了什么、怎样才算真过去：都不进注入');
eq([/不许被一句话解决/.test(txt), /不许有人恰好早有准备/.test(txt), /不许用体谅和好意把它化掉/.test(txt), /可以开始想办法/.test(txt), /不要替它收尾/.test(txt)], [true, true, true, true, true], '贴耳语：四条退路堵上，但不堵「想办法」');

// ---------- 3. God 提示词 ----------
fresh(); book.level = 'steep'; book.note = '别动我的猫';
book.bumps = [{ name: '桥断了', text: '唯一的桥被冲垮了', price: '绕路多花一天', round: 2 }];
book.active = { name: '他不肯签字', text: '管事的把笔放下了', price: '有人低头', round: 4 }; book.used = true;
var mat = { card: '卡', persona: '人设', world: '书', digest: '摘要们', recent: '现场', memory: '', premise: '', scene: null, rain: ['· 未婚妻上门：门铃响了'] };
var up = bumpUserPrompt(book, mat, 'plan');
eq(['【角色卡（全部）】\n卡', '【user 的人设（全部）】\n人设', '【角色世界书（全部启用的条目）】\n书', '【故事到现在（未隐藏楼层的摘要，从旧到新）】\n摘要们', '【此刻的现场（最近几层全文）】\n现场', '别动我的猫', '【崎岖度】\n绝壁：']
  .map(function (x) { return up.indexOf(x) >= 0; }).indexOf(false), -1, 'God 读的料与剧情雨同一套，外加崎岖度和玩家的话');
eq([up.indexOf('1. 第 2 轮 · 桥断了：唯一的桥被冲垮了') > 0, up.indexOf('你当时定的「怎样才算真过去」：绕路多花一天') > 0, up.indexOf('2. 第 4 轮 · 他不肯签字') > 0, up.indexOf('只是嘴上过去了、被轻飘飘带过，就让它反弹') > 0], [true, true, true, true], '立过的坎和当时的判据都给它，并要它对照正文判反弹');
eq(up.indexOf('【剧情雨最近落下的事（另一位 God 投的，已经发生）】\n· 未婚妻上门：门铃响了') > 0, true, '剧情雨刚落下的事也给它：接得上，不打架');
eq([up.indexOf('够，就 PASS') > 0, bumpUserPrompt(book, mat, 'force').indexOf('不可 PASS') > 0], [true, true], '例行的一眼可以放行；你点的不许放行');
eq(up.indexOf('【角色卡') < up.indexOf('【崎岖度】') && up.indexOf('【崎岖度】') < up.indexOf('【此刻的现场'), true, '稳定的大块排前面、变的排后面：方便上游缓存');
book.active.used = false; book.used = false;
eq(bumpUserPrompt(book, mat, 'plan').indexOf('他不肯签字') < 0, true, '还没立起来的那道不算立过');
// v3.17：坎不再读萤火之罩的东西——罩开着时坎根本不出手
mat.scene = { name: '夜班医院', env: 'e', cast: 'c', rules: 'r', exit: '找到出口' }; mat.premise = '无限流';
eq([bumpUserPrompt(book, mat, 'plan').indexOf('夜班医院') < 0, bumpUserPrompt(book, mat, 'plan').indexOf('无限流') < 0], [true, true], '就算料里混进了罩的底稿和环境卡，坎的请求里也不带');

// ---------- 4. 流程 ----------
fresh();
apiReply = 'PASS\n两人正僵着';
bumpStart();
eq([book.on, !!bumpFlight], [true, true], '上路：God 先看一眼现场');
bumpFlight.then(function () {
  eq([apiCalls.length, apiCalls[0].label, book.active, injected, book.last_look], [1, '坎', null, '', { round: 0, pass: true, note: '两人正僵着' }], '第一眼放行：不出坎，理由留给你看');
  eq(/戏够紧，放行——两人正僵着/.test(logs[logs.length - 1]), true, '放行留痕');
  bumpOnAiMessage();
  eq(apiCalls.length, 1, '同一轮重抽不重看');
  apiReply = bump('药只够一人');
  round();                              // 第 1 轮回复落地：间隔 1，到点
  eq(!!bumpFlight, true, '第 1 轮：到点，God 在空档里看');
  return bumpFlight;
}).then(function () {
  eq([apiCalls.length, book.planned && book.planned.bump.name, book.active, injected, book.last_look.pass, book.last_look.note], [2, '药只够一人', null, '', false, '难题被一句话解决了'], '太顺了：出一道坎，先备着，不当场贴');
  eq(/God 觉得太顺了（难题被一句话解决了），备好了一道坎「药只够一人」/.test(logs[logs.length - 1]), true, '它看到了什么留痕——判错了你知道');
  bumpOnAiMessage();
  eq(apiCalls.length, 2, '备着的时候重抽：不再看');
  bumpOnUserMessage();                  // 第 2 轮：贴上
  eq([book.s_round, book.active.name, book.active.round, book.planned, injected.indexOf('【眼前的一道坎') === 0], [2, '药只够一人', 2, null, true], '第 2 轮你发言的瞬间贴上（同步注入）');
  bumpOnUserMessage();
  eq([book.s_round, book.active.name, book.bumps.length], [3, '药只够一人', 0], '连发、回复还没来：这道坎原地不动，不吞');
  apiReply = 'PASS\n这道坎还立着';
  bumpOnAiMessage();
  eq([book.used, !!bumpFlight], [true, true], '回复落地：立过了；间隔 1，God 接着看这道坎过得怎么样');
  return bumpFlight;
}).then(function () {
  eq([apiCalls.length, apiCalls[2].user.indexOf('药只够一人：药箱里只剩一支退烧针') > 0, apiCalls[2].user.indexOf('你当时定的「怎样才算真过去」：有人为这支针付出点什么') > 0], [3, true, true], '下一眼的请求里带着刚立的那道和它的判据');
  bumpOnUserMessage();
  eq([book.active, injected, book.bumps.length, book.bumps[0].name], [null, '', 1, '药只够一人'], '你再发言：退场，撤下耳边那段话，记进坎迹');

  // 间隔 3：不到点不看
  fresh(); book.every = 3;
  apiReply = 'PASS';
  bumpStart();
  return bumpFlight;
}).then(function () {
  round(); round();
  eq(apiCalls.length, 1, '间隔 3：第 1、2 轮不看');
  apiReply = bump('桥断了');
  round();
  eq(!!bumpFlight, true, '第 3 轮：到点');
  return bumpFlight;
}).then(function () {
  eq(book.planned.bump.name, '桥断了', '出了坎');
  round(); round();
  eq([apiCalls.length, !!bumpFlight, book.bumps.length], [2, false, 1], '看过一眼之后重新数：第 4、5 轮不看；备着的那道第 4 轮贴上、第 5 轮退场');
  apiReply = 'PASS';
  round();
  eq(!!bumpFlight, true, '第 6 轮：又到点');
  return bumpFlight;
}).then(function () {
  eq(apiCalls.length, 3, '第三眼');

  // 雨要落的那一轮，坎让路
  fresh(); apiReply = 'PASS'; bumpStart();
  return bumpFlight;
}).then(function () {
  storyObj.rain_book = { on: true, planned: { drop: { name: '未婚妻上门' } }, active: null, used: false };
  round();
  eq([apiCalls.length, !!bumpFlight], [1, false], '剧情雨备好了下一场：这一眼不看');
  storyObj.rain_book = { on: true, planned: null, active: { name: 'x' }, used: false };
  round();
  eq(apiCalls.length, 1, '剧情雨贴着还没落：也不看');
  storyObj.rain_book = { on: true, planned: null, active: null, used: false }; rainFlight = {};
  round();
  eq(apiCalls.length, 1, '剧情雨的 God 正在写：也不看');
  rainFlight = null;
  storyObj.rain_book = { on: true, planned: null, active: { name: 'x' }, used: true };
  apiReply = bump('反弹');
  round();
  eq(!!bumpFlight, true, '雨刚落过（已经进了正文）：照常看——雨落下的事被化掉，正是出坎的时候');
  return bumpFlight;
}).then(function () {
  eq(book.planned.bump.name, '反弹', '备着');
  storyObj.rain_book = { on: true, planned: null, active: { name: '新的一场' }, used: false };
  bumpOnUserMessage();
  eq([book.active, book.planned.bump.name, injected], [null, '反弹', ''], '你发言时雨这一轮要落：坎不贴，再等一轮');
  storyObj.rain_book.used = true;
  bumpOnUserMessage();
  eq([book.active.name, book.planned], ['反弹', null], '下一轮雨落完了：坎贴上');
  storyObj.rain_book = { on: false, planned: { drop: {} }, active: null };
  eq(rainTakesNextRound(), false, '雨停着：它账本里的残留不算数');

  // 现在来一道
  fresh(); apiReply = 'PASS'; bumpStart();
  return bumpFlight;
}).then(function () {
  apiReply = bump('点的');
  bumpNow();
  return bumpFlight;
}).then(function () {
  eq([book.active.name, book.active.round, apiCalls[1].user.indexOf('不可 PASS') > 0, apiCalls[1].opts.temperature > apiCalls[0].opts.temperature, injected.indexOf('点的') > 0], ['点的', 1, true, true, true], '现在来一道：不许放行，当场贴上');
  apiReply = 'PASS\n我觉得够了'; toasts = [];
  bumpNow();
  return bumpFlight;
}).then(function () {
  eq([book.active.name, /God 回了 PASS（这一步不允许放行）/.test(logs[logs.length - 1]), toasts.length], ['点的', true, 1], '你点了它却放行：不换，告诉你再点一次');
  apiReply = bump('再点');
  bumpNow();
  return bumpFlight;
}).then(function () {
  eq([book.active.name, book.bumps.length, logs.some(function (l) { return /「点的」还没立起来就被换掉了/.test(l); })], ['再点', 0, true], '还没立起来就被换：不记进坎迹');
  bumpSkip();
  eq([book.active, injected, book.on], [null, '', true], '这一道不要：撤下，还在山路上');

  // 走平路时飞在路上的那一眼：作废
  apiReply = bump('迟到的');
  bumpNow();
  var flight = bumpFlight;
  bumpStop();
  eq([book.on, injected], [false, ''], '走平路：撤下，停止');
  return flight;
}).then(function () {
  eq([book.active, book.planned], [null, null], '走平路之后落地的那一眼作废');
  var n = apiCalls.length, r = book.s_round;
  round(); round();
  eq([apiCalls.length, book.s_round], [n, r], '平路上：不数轮，不看');

  // 切聊天
  fresh(); apiReply = bump('第一道'); book.level = 'steep'; bumpStart();
  return bumpFlight;
}).then(function () {
  eq(book.active.name, '第一道', '上路第一眼就太顺：当场贴上');
  apiReply = bump('串场的');
  bumpNow();
  var flight = bumpFlight;
  chatTok = 'B';
  return flight.then(function () {
    eq(book.active.name, '第一道', '切聊天：落地的那一眼作废，不写进别的聊天');
    chatTok = 'A';
  });
}).then(function () {
  injected = '';
  bumpOnChatChanged();
  eq(injected.indexOf('【眼前的一道坎') === 0, true, '切回这个聊天：立着的那道重新贴上');
  on = false; injected = '残留';
  bumpOnChatChanged();
  eq(injected, '', '总闸拉着：只清不挂');
  var n = apiCalls.length;
  bumpStart(); bumpNow();
  eq(apiCalls.length, n, '总闸拉着：上路、现在来一道都拦在门口');
  on = true;

  // 秘密后改
  secret = book.active.text.slice(0, 10) + '后面'; storyObj.hidden_secret = secret; logs = [];
  bumpInjectActive();
  eq([injected, /和第一幕的秘密重合/.test(logs[0])], ['', true], '秘密后改撞上了立着的这道：空着不贴，报错上墙');
  secret = ''; storyObj.hidden_secret = '';
  bumpInjectActive();
  eq(injected.indexOf('【眼前的一道坎') === 0, true, '改干净了照常贴上');

  // 出错
  fresh(); apiReply = new Error('HTTP 502'); bumpStart();
  return bumpFlight;
}).then(function () {
  eq([book.on, book.active, /✗ God 这一眼没看成：HTTP 502/.test(logs[logs.length - 1]), toasts.length], [true, null, true, 1], '第一眼没看成：还在山路上，报错给人看');
  apiReply = 'PASS';
  round();
  return bumpFlight;
}).then(function () {
  eq(apiCalls.length, 2, '下次到点接着看');

  // v3.17 萤火之罩开着：坎歇着
  fresh(); book.level = 'steep'; apiReply = bump('罩前的一道'); bumpStart();
  return bumpFlight;
}).then(function () {
  eq(injected.indexOf('罩前的一道') > 0, true, '（先上路，立着一道）');
  storyObj.mist_book = { on: true };
  bumpInjectActive();
  eq(injected, '', '罩一开：耳边那一道撤下');
  var snap = JSON.stringify([book.s_round, book.active.name, book.used, book.bumps.length]);
  var n = apiCalls.length;
  round(); round(); round();
  eq([JSON.stringify([book.s_round, book.active.name, book.used, book.bumps.length]), apiCalls.length], [snap, n], '罩开着走了三轮：坎不数轮、不退场、God 不看');
  toasts = [];
  bumpNow();
  eq([apiCalls.length, /萤火之罩开着/.test(toasts[0])], [n, true], '罩开着点「现在来一道」：拦下，说明原因');
  storyObj.mist_book.on = false;
  bumpInjectActive();
  eq(injected.indexOf('罩前的一道') > 0, true, '收罩：那一道原样贴回来');
  delete storyObj.mist_book;

  book.bumps = [{ name: 'x', text: 'y' }]; book.note = '留着'; book.level = 'gentle'; book.every = 4;
  var ep = book.epoch;
  bumpReset();
  var nb = storyObj.bump_book;
  eq([nb.bumps.length, nb.on, nb.note, nb.level, nb.every, nb.epoch > ep], [0, false, '留着', 'gentle', 4, true], '清空坎迹：走回平路，崎岖度、间隔、你写的话保留');

  // 删楼后重立（v3.19）
  on = true; bumpFlight = null; rainFlight = null; storyObj = { bump_book: null };
  book = blankBumpBook(); book.on = true; book.every = 99; book.s_round = 3; logs = []; toasts = []; injected = '';
  stageBump(book, { id: 'b1', name: '车坏了', text: '车在半路抛锚', why: '太顺', price: '得有人走回去求助' }, '太顺', 4);
  bumpOnUserMessage(); bumpOnAiMessage();
  eq([book.active.name, book.used], ['车坏了', true], '这一道随回复立过了');
  bumpRedo();
  eq([book.active.name, book.used, book.bumps.length, injected.indexOf('车在半路抛锚') >= 0, /重立一次/.test(logs[logs.length - 1])], ['车坏了', false, 0, true, true], '重立：当它没立过，还在耳边，日志留痕');
  bumpOnUserMessage();
  eq([book.active && book.active.name, book.bumps.length], ['车坏了', 0], '删掉重发的那一条：不退场、不记进坎迹');
  bumpOnAiMessage(); bumpOnUserMessage();
  eq([book.active, book.bumps.length, book.bumps[0].price], [null, 1, '得有人走回去求助'], '这回真立过了才记账，判据还在');
  bumpRedo();
  eq([book.active.name, book.bumps.length, book.used], ['车坏了', 0, false], '已经记进坎迹的那一道：请回来，从坎迹里划掉');
  toasts = []; bumpRedo();
  eq(/没有可以重立/.test(toasts[0]), true, '还没立过：没什么可重立的');

  console.log(fails ? ('\n' + fails + ' FAILED') : '\nALL PASS');
  process.exit(fails ? 1 : 0);
}).catch(function (e) { console.log('✗ 测试自己炸了：', e && e.stack || e); process.exit(1); });
