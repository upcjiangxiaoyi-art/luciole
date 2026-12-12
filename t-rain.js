// 剧情雨测试：从 index.js 抠出真实函数，只把账本、注入、日志、API、酒馆上下文换成假的。
// 跑法：node t-rain.js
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
  // 多行常量（数组 / 对象）：从「    var NAME = 」起，收在第一个以 ; 结尾的顶格行
  var lines = src.split('\n');
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('    var ' + name + ' = ') === 0) {
      for (var k = i; k < lines.length; k++) if (/;\s*(\/\/.*)?$/.test(lines[k]) && (k === i || /^    \S/.test(lines[k]))) return lines.slice(i, k + 1).join('\n');
    }
  }
  throw new Error('no var ' + name);
}
var fns = ['trim', 'peek', 'clamp', 'isObject', 'isArray', 'uid', 'hasResidualMacro', 'recoverJsonObject', 'assertNotUpstreamRefusal',
  'guardedFragment', 'forbidLeakCheck', 'boundedText', 'tagList', 'escapeReg', 'storyReader', 'visibleStory', 'cleanMessageText', 'stripHtmlTags', 'floorSummary', 'storyDigest',
  'characterCardFullText', 'userPersonaText',
  'rainPresets', 'findRainPreset', 'rainPicks', 'rainAllPicks', 'rainRoll', 'rainPickNames', 'rainPresetNameTaken', 'addRainPreset', 'removeRainPreset',
  'blankRainBook', 'rainEvery', 'rainDropText', 'rainLeak', 'rainInjectActive', 'rainGatherMaterials', 'rainReadLine', 'rainUserPrompt',
  'looseRainFields', 'parseRainDrop', 'retireDrop', 'stageDrop', 'askRainGod', 'rainStart', 'rainNow', 'rainSkip', 'rainStop', 'rainReset',
  'rainOnUserMessage', 'rainOnAiMessage', 'rainOnChatChanged', 'domeOn', 'redoPeek', 'redoSlot', 'rainRedo'];
var code = ['RAIN_DEFAULT_EVERY', 'RAIN_TEXT_MAX', 'RAIN_KEEP', 'RAIN_TONE_GROUPS', 'RAIN_TONES', 'RAIN_TONE_TEXT', 'RAIN_LIMITS', 'RAIN_TRAILER', 'RAIN_PRESET_MAX', 'RAIN_PRESET_NAME_MAX', 'RAIN_PRESET_TEXT_MAX'].map(grabVar).join('\n') + '\n' + fns.map(grab).join('\n');

var logs = [], toasts = [], injected = '', apiCalls = [], apiReply, chatTok = 'A', on = true, secret = '';
var book, storyObj, rainFlight = null, rainLastRead = null;
var sets = { rain_sum_tags: '摘要, summary, 小结, 总结', rain_full_n: 4, ctx_strip: 'thinking, think', ctx_prefer: '', rain_presets: [], rain_no_builtin: false };
var savedSettings = 0;
function saveSettings() { savedSettings++; }
var tavern = { chat: [], characters: [], characterId: 0, name1: '阿江', powerUserSettings: { persona_description: '一个嘴硬的画师' } };
function settings() { return sets; }
function ctx() { return tavern; }
function activeCharacterRecords() { return tavern.characters; }
function story() { return storyObj; }
function rainBook() { return book; }
function rainLog(m) { logs.push(m); }
function saveStory() {}
function renderRainPanel() {}
function toast(m) { toasts.push(m); }
function rainInject(t) { injected = on ? t : ''; }
function rainClearInjection() { injected = ''; }
function isOn() { return on; }
function chatToken() { return chatTok; }
function chatChangedSince(t) { return t && chatTok && t !== chatTok; }
function readCharacterWorldBooks() { return Promise.resolve({ text: '世界书：城南有一家只在雨天开门的当铺。' }); }
function buildPrompt() { return 'sys'; }
function powerGate() { return !on; }
function readFormIntoSettings() {}
function callGodApi(label, sys, user, opts) {
  apiCalls.push({ label: label, user: user, opts: opts || {} });
  return apiReply instanceof Error ? Promise.reject(apiReply) : Promise.resolve(typeof apiReply === 'function' ? apiReply() : apiReply);
}
// v3.16：读料保险丝是全局常量，从真文件里取，不在测试里另写一份
eval(src.match(/^    var READ_FUSE = .*$/m)[0]);
eval(code);

var fails = 0;
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) { fails++; console.log('✗', msg, '\n   got', JSON.stringify(a), '\n   want', JSON.stringify(b)); } else console.log('✓', msg); }
function why(fn) { try { fn(); return null; } catch (e) { return e.message; } }
function drop(name, extra) { var o = { name: name, tone: '狗血', text: '门铃响了。门外站着一个拖着行李箱的女人，自称是他的未婚妻。', seed: '婚书是真的' }; for (var k in (extra || {})) o[k] = extra[k]; return JSON.stringify(o); }
function fresh() { book = blankRainBook(); storyObj = { rain_book: book, hidden_secret: secret }; logs = []; toasts = []; apiCalls = []; injected = ''; rainFlight = null; chatTok = 'A'; on = true; }

// ---------- 1. 一层楼的摘要怎么认 ----------
var T = ['摘要', 'summary', '小结'];
eq(floorSummary('正文一大段。<摘要>两人在码头分开</摘要>', T), '两人在码头分开', '<摘要>块：只取块内');
eq(floorSummary('正文<SUMMARY>大写标签也认</SUMMARY>', T), '大写标签也认', '标签名不分大小写');
eq(floorSummary('正文<details><summary>本轮摘要</summary>她收下了那把伞</details>', T), '她收下了那把伞', '折叠块：标题沾「摘要」，取标题后面的内容，不取标题');
eq(floorSummary('正文<details><summary>状态栏</summary>好感 30</details>', T), '', '折叠块标题不沾边（状态栏）：不当摘要');
eq(floorSummary('<details><summary>Summary</summary><p>他<b>认出</b>了她</p></details>', T), '他认出了她', '块里的 HTML 标签剥掉');
eq(floorSummary('<thinking>我先想想<摘要>这是思考里的假摘要</摘要></thinking>正文<摘要>真的</摘要>', T), '真的', '思维链块里的不算');
eq(floorSummary('只有正文，没有摘要块', T), '', '没有摘要块：返回空，由调用方读正文');
eq(floorSummary('<摘要>a</摘要>正文<小结>b</小结>', T), 'a\nb', '一层楼里有几个就都取');
eq(floorSummary('<摘要>x</摘要>', []), '', '标签清空了：一个都不认');

// ---------- 2. God 的读本：未隐藏楼层的摘要 + 最近几层全文 ----------
function floor(user, mes, extra) { var m = { is_user: !!user, name: user ? '阿江' : '沈砚', mes: mes }; for (var k in (extra || {})) m[k] = extra[k]; return m; }
tavern.chat = [
  floor(false, '很早的一楼，早就不该被读到了', { is_system: true }),
  floor(false, '开场一大段正文。<摘要>两人在雨夜的当铺相遇</摘要>'),
  floor(true, '我把伞递给他'),
  floor(false, '<thinking>想</thinking>第二段正文很长很长。<details><summary>摘要</summary>他认出了伞柄上的刻字</details>'),
  floor(true, '被隐藏的一句话', { is_system: true }),
  floor(true, '「这伞是你的？」'),
  floor(false, '他没有回答，只是把伞收了起来。<摘要>他收起了伞，没有承认</摘要>'),
  floor(true, '我转身要走'),
  floor(false, '门外忽然下起了大雨。')
];
var dg = storyDigest(4, 30000, 8000);
eq([dg.stats.floors, dg.stats.hidden, dg.stats.recent, dg.stats.tagged, dg.stats.untagged, dg.stats.cap, dg.stats.dropped], [7, 2, 4, 2, 1, 0, 0], '隐藏楼不读；最近 4 层全文，更早 3 层里 2 层有摘要');
eq(dg.digest, '沈砚：两人在雨夜的当铺相遇\n玩家：我把伞递给他\n沈砚：他认出了伞柄上的刻字', '有摘要块的读摘要，没有的读正文；从旧到新');
eq(dg.digest.indexOf('开场一大段') < 0 && dg.digest.indexOf('被隐藏') < 0 && dg.digest.indexOf('很早的一楼') < 0, true, '有摘要的楼正文不进；隐藏楼一个字不进');
eq([dg.recent.indexOf('门外忽然下起了大雨') > 0, dg.recent.indexOf('「这伞是你的？」') >= 0, dg.recent.indexOf('想') < 0], [true, true, true], '最近几层是全文，思维链剥掉');
eq(dg.recent.indexOf('他没有回答，只是把伞收了起来。') > 0, true, '最近几层不换成摘要：God 要看此刻的现场');
dg = storyDigest(0, 30000, 8000);
eq([dg.stats.recent, dg.recent, dg.stats.tagged + dg.stats.untagged], [0, '', 7], '全文层数设 0：全部走摘要');
// 装不下：先裁没有摘要块的楼，摘要一个字不动
tavern.chat = [floor(false, new Array(60).join('手动总结的一大段。')), floor(false, '<摘要>甲</摘要>'), floor(false, '<摘要>乙</摘要>'), floor(true, '最新')];
dg = storyDigest(1, 400, 8000);
eq([dg.stats.cap, dg.stats.dropped, dg.digest.indexOf('沈砚：甲') > 0, dg.digest.indexOf('沈砚：乙') > 0, dg.digest.indexOf('手动总结的一大段。') === 3], [300, 0, true, true, true], '装不下先把没摘要块的楼裁短；最前面那楼（常是手动大总结）留着开头，不整楼丢');
dg = storyDigest(1, 30000, 8000);
eq([dg.stats.cap, dg.digest.length > 500], [0, true], '装得下：一个字不裁');
dg = storyDigest(1, 12, 8000);
eq([dg.stats.dropped > 0, dg.digest.length <= 12, dg.digest.indexOf('乙') >= 0], [true, true, true], '实在装不下才从最旧的丢，留最新的');
// 全文预算不够的那几层退回摘要，不凭空消失
tavern.chat = [floor(false, '第一层<摘要>一</摘要>'), floor(false, '第二层正文<摘要>二</摘要>'), floor(true, '第三层')];
dg = storyDigest(3, 30000, 12);
eq([dg.stats.recent, dg.recent, dg.digest], [1, '玩家：第三层', '沈砚：一\n沈砚：二'], '全文装不下的层退回去读摘要');
// 酒馆「总结」扩展
tavern.chat = [floor(false, '甲', { extra: { memory: '旧总结' } }), floor(false, '乙', { extra: { memory: '新总结' } }), floor(true, '丙')];
eq(storyDigest(1, 30000, 8000).memory, '新总结', '酒馆总结扩展：取最新的一份');

// 角色卡全部 / 人设全部
tavern.characters = [{ name: '沈砚', description: '当铺少东家', personality: '冷', scenario: '民国', first_mes: '雨夜开场白', mes_example: '<START>示例',
  data: { extensions: { depth_prompt: { prompt: '他欠着一笔旧账' } }, system_prompt: '卡内提示', creator_notes: '作者说明不该进' } }];
var cardFull = characterCardFullText(24000);
eq(['当铺少东家', '性格：冷', '场景：民国', '开场白：雨夜开场白', '对话示例：<START>示例', '角色备注：他欠着一笔旧账', '卡内系统提示：卡内提示'].map(function (x) { return cardFull.indexOf(x) >= 0; }).indexOf(false), -1, '角色卡全部：描述、性格、场景、开场白、示例、角色备注、卡内提示都读');
eq(cardFull.indexOf('作者说明') < 0, true, 'creator_notes 是写给人看的，不读');
eq(userPersonaText(8000), '姓名：阿江\n一个嘴硬的画师', 'user 人设全部');
// v3.16：上限放开成保险丝——以前 24000 / 48000 / 30000 字就截，现在正常大小的料一个字不裁
var bigCard = tavern.characters[0].description;
tavern.characters[0].description = new Array(60001).join('设');
eq([characterCardFullText(RAIN_LIMITS.card).indexOf('超长截断') < 0, characterCardFullText(RAIN_LIMITS.card).length > 60000], [true, true], '六万字的角色卡：一个字不裁（以前 24000 字就截）');
tavern.characters[0].description = bigCard;
eq([RAIN_LIMITS.card >= 100000, RAIN_LIMITS.world >= 200000, RAIN_LIMITS.digest >= 100000, RAIN_LIMITS.recent >= 40000, RAIN_LIMITS.card + RAIN_LIMITS.persona + RAIN_LIMITS.world + RAIN_LIMITS.digest + RAIN_LIMITS.recent <= 700000],
  [true, true, true, true, true], 'God 的读料跟全局保险丝走：单样都在十万字以上，五样顶满不超过七十万字');
var saveChat = tavern.chat;
tavern.chat = []; for (var fz = 0; fz < 120; fz++) tavern.chat.push(floor(false, new Array(801).join('字')));
var dgBig = storyDigest(4, RAIN_LIMITS.digest, RAIN_LIMITS.recent);
eq([dgBig.stats.cap, dgBig.stats.dropped, dgBig.stats.recent, dgBig.digest.length > 90000], [0, 0, 4, true], '一百多层、每层八百字、都没有摘要块：九万多字照单全收，不裁不丢（以前三万字就开始裁）');
tavern.chat = saveChat;

// ---------- 3. 解析 ----------
var v = parseRainDrop(drop('未婚妻上门'));
eq([v.name, v.tone, v.seed, v.text.indexOf('门铃响了') === 0, /^rain_/.test(v.id)], ['未婚妻上门', '狗血', '婚书是真的', true, true], 'JSON 一场雨');
eq(parseRainDrop('```json\n' + drop('停电') + '\n```').name, '停电', '代码块');
eq(parseRainDrop('好的，这一场：' + drop('猫叼走了戒指') + '\n希望你喜欢').name, '猫叼走了戒指', '前言后记 + JSON 救援');
eq(parseRainDrop(JSON.stringify({ drop: { name: 'a', text: '一件事' } })).text, '一件事', '套了一层 drop 也认');
eq(parseRainDrop(JSON.stringify({ text: '只有正文' })).name, '无名雨', '没起名：补一个');
eq(parseRainDrop('{"name":"撞破","tone":"修罗场","text":"她推开门，听见有人说"你早就知道了"。屋里静了。","seed":"那句话不是说给她听的"}').text, '她推开门，听见有人说"你早就知道了"。屋里静了。', '正文里有没转义的英文引号：宽松兜底救回来');
eq(/没写正文/.test(why(function () { parseRainDrop(JSON.stringify({ name: 'a', text: '  ' })); })), true, '空正文不收');
eq(/不是合法 JSON/.test(why(function () { parseRainDrop('嗯……我想想'); })), true, '胡话抛错');
eq(/酒馆宏/.test(why(function () { parseRainDrop(drop('a', { text: '{{user}} 的门被敲响了' })); })), true, '残留宏拦下');
eq(/上游拦截/.test(why(function () { parseRainDrop('prompt could not be submitted'); })), true, '上游拦截识别');
eq(parseRainDrop(drop('a', { text: new Array(900).join('长') })).text.length, 600, '超长正文截到上限');
secret = '她其实是狐狸精，顶替了沈家小姐的身份'; storyObj = { hidden_secret: secret };
eq(/和第一幕秘密重合/.test(why(function () { parseRainDrop(drop('a', { text: '有人在街上喊：她其实是狐狸精，顶替了别人！' })); })), true, '雨里写进了第一幕的秘密：安检拦下');
eq(why(function () { parseRainDrop(drop('a', { seed: '她其实是狐狸精，顶替了沈家小姐的身份' })); }), null, '后手不进演员上下文，不查');
secret = '';

// ---------- 4. 落到演员耳边的字 ----------
var txt = rainDropText(v);
eq([txt.indexOf('【剧情雨 · 此刻落下】') === 0, txt.indexOf('未婚妻上门') > 0, txt.indexOf('调子：狗血') > 0, txt.indexOf('门铃响了') > 0], [true, true, true, true], '名字、调子、正文进注入');
eq(txt.indexOf('婚书是真的') < 0, true, '后手（seed）不进注入');
eq([/不要淡化/.test(txt), /只给了事件，没给反应/.test(txt), /不要替它收尾/.test(txt)], [true, true, true], '贴耳语：不淡化、不化解、反应由演员演、不收尾');

// ---------- 5. God 提示词 ----------
fresh(); book.tones = ['狗血', '搞笑']; book.taste = '不要死人';
book.drops = [{ name: '停电', tone: '搞笑', text: '全城停电了', seed: '有人趁黑换了东西', round: 2 }];
book.active = { name: '撞破', tone: '搞笑', text: '门被推开', seed: '', round: 5 }; book.used = true;
var mat = { card: '卡', persona: '人设', world: '书', digest: '摘要们', recent: '现场', memory: '', premise: '', scene: null };
var up = rainUserPrompt(book, mat, 'plan');
eq(['【玩家想淋什么雨】', '勾选的调子：狗血、搞笑', '不要死人', '【角色卡（全部）】\n卡', '【user 的人设（全部）】\n人设', '【角色世界书（全部启用的条目）】\n书', '【故事到现在（未隐藏楼层的摘要，从旧到新）】\n摘要们', '【此刻的现场（最近几层全文）】\n现场']
  .map(function (x) { return up.indexOf(x) >= 0; }).indexOf(false), -1, 'God 读的范围：口味、角色卡全部、人设全部、世界书全部、未隐藏楼层的摘要、现场');
eq([up.indexOf('1. 第 2 轮 · 停电〔搞笑〕：全城停电了') > 0, up.indexOf('你当时留的后手：有人趁黑换了东西') > 0, up.indexOf('2. 第 5 轮 · 撞破〔搞笑〕：门被推开') > 0], [true, true, true], '下过的雨和当时的后手都给它；刚落下的那场也算');
eq(up.indexOf('最近两场都是「搞笑」。这一场换一种调子。') > 0, true, '连着两场同一个调子：提醒换一种');
book.active.used = false; book.used = false;
eq(rainUserPrompt(book, mat, 'now').indexOf('撞破') < 0, true, '台上那场还没落过：不算下过，不给它看');
fresh();
up = rainUserPrompt(book, mat, 'now');
eq([up.indexOf('那就写你自己最想玩的') > 0, up.indexOf('【下过的雨') < 0, up.indexOf('玩家点了「现在下一场」') > 0], [true, true, true], '没写口味：让 God 写自己想玩的；没下过雨就没有那一栏');
// v3.17：雨不再读萤火之罩的东西——罩开着时雨根本不出手，两边不掺合
mat.scene = { name: '夜班医院', env: 'e', cast: 'c', rules: 'r', exit: '找到出口' }; mat.premise = '无限流';
up = rainUserPrompt(book, mat, 'plan');
eq([up.indexOf('无限流') < 0, up.indexOf('夜班医院') < 0, up.indexOf('找到出口') < 0], [true, true, true], '就算料里混进了罩的底稿和环境卡，雨的请求里也不带');
eq(/⚠/.test(rainReadLine({ card: 'x', persona: '', world: '', stats: { tagged: 3, untagged: 2, dropped: 0, recent: 4, hidden: 5, cap: 0 }, cut: [] })), false, '读料汇报：没裁就不报警');
eq(/⚠ 没有摘要块的楼每层只读了前 300 字；最旧的 2 层装不下；世界书超过上限被截断/.test(rainReadLine({ card: 'x', persona: '', world: '', stats: { tagged: 3, untagged: 9, dropped: 2, recent: 4, cap: 300 }, cut: ['世界书'] })), true, '读料汇报：裁了哪里照实说');

// ---------- 5b. 自拟预设仓 ----------
fresh(); sets.rain_presets = []; sets.rain_no_builtin = false; savedSettings = 0;
var xiu = addRainPreset('  修仙  ', '秘境开启、宗门大比、天劫将至。有机缘也要有劫数。');
var tian = addRainPreset('甜甜恋爱', '');
eq([typeof xiu, xiu.name, /^rp_/.test(xiu.id), tian.text, sets.rain_presets.length, savedSettings], ['object', '修仙', true, '', 2, 2], '拟两个：存进全局的仓里，说明可以空着只留名字');
eq([addRainPreset('', 'x'), addRainPreset('修仙', '另一个'), addRainPreset('狗血', '撞内置')], ['先给它起个名字', '已经有一个叫「修仙」的签了，换个名字', '已经有一个叫「狗血」的签了，换个名字'], '没名字、重名、撞内置名：不收，说人话');
eq(addRainPreset(new Array(40).join('长'), new Array(900).join('字')).name.length, 12, '名字超长截到 12 字');
eq(sets.rain_presets[2].text.length, 600, '说明超长截到 600 字');
sets.rain_presets.pop();
var keep = sets.rain_presets.slice(0);
for (var z = 0; sets.rain_presets.length < 60; z++) sets.rain_presets.push({ id: 'rp_fill' + z, name: '填' + z, text: '' });
eq(/已经有 60 个了/.test(addRainPreset('第六十一个', '')), true, '仓有上限：满了说清楚');
sets.rain_presets = keep;
book.tones = ['狗血', xiu.id, 'rp_早就删了的', tian.id];
eq(rainPicks(book).map(function (p) { return p.name + (p.own ? '*' : ''); }), ['狗血', '修仙*', '甜甜恋爱*'], '勾选解析：内置和自拟混着勾，仓里已经没有的自动失效');
up = rainUserPrompt(book, { card: '', persona: '', world: '', digest: '', recent: '' }, 'plan');
eq([up.indexOf('勾选的调子：狗血、修仙、甜甜恋爱（一场只挑一种）') > 0, up.indexOf('其中玩家自拟的调子，是这个意思（照着它下）：\n· 修仙：秘境开启、宗门大比、天劫将至。有机缘也要有劫数。') > 0, up.indexOf('· 甜甜恋爱') < 0, up.indexOf('rp_') < 0], [true, true, true, true],
  'God 请求：自拟的名字进调子列表，写了说明的附上说明；只有名字的不硬凑说明；id 不外露');
xiu.name = '修真';
eq(rainPickNames(book), ['狗血', '修真', '甜甜恋爱'], '改名：勾着的签跟着改，不失联（存的是 id）');
xiu.name = '修仙';
sets.rain_no_builtin = true;
eq(rainPickNames(book), ['修仙', '甜甜恋爱'], '收起内置：内置的不算，只剩自拟的');
sets.rain_no_builtin = false;
book.tones = [tian.id];
book.drops = [{ name: 'a', tone: '甜甜恋爱', text: 'x', seed: '', round: 1 }, { name: 'b', tone: '甜甜恋爱', text: 'y', seed: '', round: 2 }];
up = rainUserPrompt(book, { card: '', persona: '', world: '', digest: '', recent: '' }, 'plan');
eq([up.indexOf('勾选的调子：甜甜恋爱\n') > 0 || /勾选的调子：甜甜恋爱$/m.test(up), up.indexOf('这一场换一种调子') < 0], [true, true], '只勾了一种：就是只想淋这一种，不催 God 换调子');
book.tones = [tian.id, xiu.id];
eq(rainUserPrompt(book, { card: '', persona: '', world: '', digest: '', recent: '' }, 'plan').indexOf('最近两场都是「甜甜恋爱」。这一场换一种调子。') > 0, true, '勾了两种又连下两场同一种：照常提醒换');
var gone = removeRainPreset(tian.id);
eq([gone.name, sets.rain_presets.length, book.tones, rainPickNames(book)], ['甜甜恋爱', 1, [xiu.id], ['修仙']], '从仓里删掉：这个聊天里勾着的顺手摘掉');
eq(removeRainPreset('rp_不存在'), null, '删一个不存在的：不炸');
sets.rain_presets = [];

// ---------- 5c. 题材签、感情签、骰子（v3.18） ----------
fresh(); sets.rain_presets = []; sets.rain_no_builtin = false;
eq([RAIN_TONES.length, RAIN_TONES.slice(0, 8).join(''), RAIN_TONE_GROUPS.map(function (g) { return g.label + g.names.length; }).join(' ')], [24, '狗血天马行空搞笑修罗场虐心发糖惊悚奇遇', '调子10 题材3 感情11'], '内置签三组共 24 个；原来的八个名字和顺序没动（老聊天里勾着的不失联）');
eq(['古言', '现言', '玛丽苏', '暗恋', '吃醋', '破镜重圆', '追妻火葬场', '相爱相杀', '救赎', '强制爱', '先婚后爱', '欢喜冤家', '海王斗法', '风流债'].map(function (n) { return RAIN_TONES.indexOf(n) >= 0 && !!RAIN_TONE_TEXT[n]; }).indexOf(false), -1, '题材签和感情签都在，而且各带一段说明');
eq([/不写真正的暴力/.test(RAIN_TONE_TEXT['强制爱']), /屈不屈服，不写/.test(RAIN_TONE_TEXT['强制爱'])], [true, true], '强制爱那一段：心跳来自张力不来自伤害；被圈住的人怎么反应不写');
eq(Object.keys(RAIN_TONE_TEXT).filter(function (n) { return !/只给|仍然只是事件|事件要长在/.test(RAIN_TONE_TEXT[n]); }), [], '每段说明都守着「只给事件」：不教 God 替角色演');
eq([RAIN_TONE_GROUPS[0].names.slice(0, 8).filter(function (n) { return RAIN_TONE_TEXT[n]; }), RAIN_TONE_GROUPS[0].names.slice(8)], [[], ['啼笑皆非', '倒霉']], '原来的八个调子名字自己说得清，不带说明；后加的两个排在它们后面');
eq([!!RAIN_TONE_TEXT['啼笑皆非'], /一场可以写两三件连着的小霉运，算一件事/.test(RAIN_TONE_TEXT['倒霉']), /不写受伤/.test(RAIN_TONE_TEXT['倒霉'])], [true, true, true], '啼笑皆非、倒霉各带说明；倒霉写明可以一场连着两三件、倒霉的是处境不是人');
book.tones = ['狗血', '古言', '追妻火葬场'];
up = rainUserPrompt(book, { card: '', persona: '', world: '', digest: '', recent: '' }, 'plan');
eq([up.indexOf('勾选的调子：狗血、古言、追妻火葬场（一场只挑一种）') > 0, up.indexOf('其中这几种调子，是这个意思：\n· 古言：晋江古言式的桥段') > 0, up.indexOf('· 追妻火葬场：给做错了事的那一方立代价') > 0, up.indexOf('· 狗血：') < 0], [true, true, true, true], '勾了题材签、感情签：说明跟着发给 God；没说明的不硬凑');
book.tones = ['狗血'];
eq(rainUserPrompt(book, { card: '', persona: '', world: '', digest: '', recent: '' }, 'plan').indexOf('是这个意思') < 0, true, '只勾了老的调子：不多一栏说明');
eq([addRainPreset('古言', 'x'), addRainPreset('救赎', 'x')], ['已经有一个叫「古言」的签了，换个名字', '已经有一个叫「救赎」的签了，换个名字'], '自拟的名字不能和新内置签撞');

// 骰子
book.tones = ['狗血', '天马行空', '搞笑']; book.dice = false;
eq(rainRoll(book, function () { return 0; }), null, '没开骰子：不掷，调子还是 God 挑');
book.dice = true; book.last_roll = '';
eq([rainRoll(book, function () { return 0; }).name, book.last_roll], ['狗血', '狗血'], '开了骰子：在勾选的三个里掷，记下掷出的是哪个');
eq(rainRoll(book, function () { return 0; }).name, '天马行空', '下一次避开上次掷出的那个（同样的随机数也不重复）');
eq(rainRoll(book, function () { return 0.999; }).name, '搞笑', '随机数顶到头也不越界');
var seen = {}; for (var rz = 0; rz < 300; rz++) seen[rainRoll(book).name] = (seen[rainRoll(book).name] || 0) + 1;
eq(Object.keys(seen).sort(), ['天马行空', '搞笑', '狗血'].sort(), '掷三百次：三个都掷得到（冷门的不会一直轮不上）');
var streak = 0, prevN = ''; for (rz = 0; rz < 200; rz++) { var nn = rainRoll(book).name; if (nn === prevN) streak++; prevN = nn; }
eq(streak, 0, '勾了不止一种：不会连着两场掷出同一个');
book.tones = ['天马行空']; book.last_roll = '天马行空';
eq(rainRoll(book, function () { return 0.5; }).name, '天马行空', '只勾了一种：掷出来就是它（没得避）');
book.tones = []; book.last_roll = '';
eq([rainAllPicks().length, rainRoll(book, function () { return 0.999; }).name], [24, '风流债'], '一个都没勾：在所有看得见的签里掷');
sets.rain_presets = [{ id: 'rp_x', name: '修仙', text: '秘境、天劫' }];
eq([rainAllPicks().length, rainRoll(book, function () { return 0.999; }).name], [25, '修仙'], '仓里自拟的也在骰子的池子里');
eq([/先从已经发生过的事里找/.test(RAIN_TONE_TEXT['风流债']), /有名有姓有凭据/.test(RAIN_TONE_TEXT['风流债']), /认不认，正主信不信、原不原谅，不写/.test(RAIN_TONE_TEXT['风流债'])], [true, true, true], '风流债：债主先从故事里已经发生过的事里找、要有凭据；认不认、原不原谅不写');
sets.rain_no_builtin = true; book.last_roll = '';
eq([rainAllPicks().length, rainRoll(book, function () { return 0; }).name], [1, '修仙'], '收起内置：骰子只在自拟的里掷');
sets.rain_presets = [];
eq(rainRoll(book, function () { return 0; }), null, '收起了内置、仓里也空：没东西可掷，交还 God');
sets.rain_no_builtin = false;
// 骰子定了之后给 God 的话
book.tones = ['狗血', '古言', '搞笑'];
var rolledPick = { key: '古言', name: '古言', text: RAIN_TONE_TEXT['古言'], own: false };
book.drops = [{ name: 'a', tone: '搞笑', text: 'x', seed: '', round: 1 }, { name: 'b', tone: '搞笑', text: 'y', seed: '', round: 2 }];
up = rainUserPrompt(book, { card: '', persona: '', world: '', digest: '', recent: '', rolled: rolledPick }, 'plan');
eq([up.indexOf('这一场的调子（骰子掷出来的，不由你选，也不要换）：古言') > 0, up.indexOf('它的意思（照着它下）：\n· 古言：晋江古言式的桥段') > 0], [true, true], '骰子定了：告诉 God 这一场就是这个调子，不由它选');
eq([up.indexOf('勾选的调子') < 0, /【玩家想淋什么雨】[^【]*狗血/.test(up), up.indexOf('这一场换一种调子') < 0], [true, false, true], '别的签不给它看（看见了就会往顺手的偏）；也不再催它换调子');
book.drops = []; book.dice = false; book.tones = [];

// ---------- 6. 流程 ----------
function round() { rainOnUserMessage(); rainOnAiMessage(); }
function run() {
  fresh();
  tavern.chat = [floor(false, '正文<摘要>相遇</摘要>'), floor(true, '你好')];
  apiReply = drop('未婚妻上门');
  rainStart();
  eq([book.on, !!rainFlight], [true, true], '开雨：置 on，God 当场起飞写第一场');
  return rainFlight.then(function () {
    eq([apiCalls.length, apiCalls[0].label, apiCalls[0].opts.max_tokens >= 1500, apiCalls[0].opts.temperature], [1, '雨', true, 1], '走 God 的长回话管道：token 给够、温度拉满');
    eq([apiCalls[0].user.indexOf('【角色卡（全部）】') >= 0, apiCalls[0].user.indexOf('【此刻的现场（最近几层全文）】\n沈砚：正文') > 0, apiCalls[0].user.indexOf('城南有一家只在雨天开门的当铺') > 0], [true, true, true], '请求里带着角色卡、现场、世界书');
    eq([book.active && book.active.name, book.active.round, book.used, injected.indexOf('门铃响了') > 0], ['未婚妻上门', 1, false, true], '第一场当场贴上，记为第 1 轮落');
    eq(/God 这次读了/.test(logs[logs.length - 1]), true, '读了什么留痕');
    rainOnAiMessage();
    eq([book.used, apiCalls.length], [true, 1], '开雨后先重抽了一下：这一场算落过，不到点不问');
    book.used = false;
    rainOnUserMessage(); rainOnUserMessage();
    eq([book.s_round, book.active.name, injected.indexOf('门铃响了') > 0, book.drops.length], [2, '未婚妻上门', true, 0], '连发两条、回复还没来：这一场原地不动，不吞');
    rainOnAiMessage();
    eq(book.used, true, '回复落地：这一场落过了');
    rainOnAiMessage();
    eq(apiCalls.length, 1, '重抽：还是落过，不重问');
    rainOnUserMessage();
    eq([book.active, injected, book.drops.length, book.drops[0].name], [null, '', 1, '未婚妻上门'], '你再发言：退场，撤下耳边那段话，记进雨迹');
    // 间隔 3，上一场记在第 1 轮：下一场最早落在第 4 轮，所以第 3 轮回复落地时起飞
    apiReply = drop('全城停电', { tone: '天马行空' });
    rainOnAiMessage();
    eq(!!rainFlight, true, '到点：God 在空档里起飞写下一场');
    return rainFlight;
  });
}
run().then(function () {
  eq([apiCalls.length, book.planned && book.planned.drop.name], [2, '全城停电'], '第二场写好了，备着');
  return null;
}).then(function () {
  // 独立再走一遍完整节拍，把时序钉死
  fresh();
  tavern.chat = [floor(true, '你好')];
  apiReply = drop('一');
  rainStart();
  return rainFlight;
}).then(function () {
  round();                       // 第 1 轮：「一」落下
  eq([book.s_round, book.used, apiCalls.length], [1, true, 1], '第 1 轮：第一场落下；不到点');
  round();                       // 第 2 轮：「一」退场；不到点
  eq([book.s_round, book.active, book.drops.length, apiCalls.length, !!rainFlight], [2, null, 1, 1, false], '第 2 轮：退场记账，空一轮，不问');
  apiReply = drop('二');
  round();                       // 第 3 轮回复落地：下一场落在第 4 轮，4−1=3 → 起飞
  eq(!!rainFlight, true, '第 3 轮回复落地：到点，God 在空档里写');
  return rainFlight;
}).then(function () {
  eq([apiCalls.length, book.planned && book.planned.drop.name, book.active, injected], [2, '二', null, ''], '写好了先备着：不当场贴，等你下一次行动');
  eq(/你的下一次行动之后落下/.test(logs[logs.length - 2]), true, '备好留痕');
  rainOnAiMessage();
  eq(apiCalls.length, 2, '备着的时候重抽：不再问');
  rainOnUserMessage();           // 第 4 轮：贴上
  eq([book.s_round, book.active.name, book.active.round, book.planned, book.last_round, injected.indexOf('【剧情雨') === 0], [4, '二', 4, null, 4, true], '第 4 轮你发言的瞬间贴上（同步注入）');
  rainOnAiMessage();
  eq([book.used, apiCalls.length], [true, 2], '第 4 轮落下；刚下过，不问');
  round();
  eq([book.drops.length, apiCalls.length], [2, 2], '第 5 轮：退场；不到点');
  apiReply = new Error('HTTP 502');
  round();                       // 第 6 轮回复落地：7−4=3 → 起飞，失败
  return rainFlight;
}).then(function () {
  eq([apiCalls.length, book.planned, /✗ God 没下成这一场：HTTP 502（下一轮再试）/.test(logs[logs.length - 1])], [3, null, true], '出错：不备牌，留痕');
  rainOnAiMessage();
  eq(apiCalls.length, 3, '同一轮重抽不重打');
  apiReply = drop('三');
  round();                       // 第 7 轮：再试
  return rainFlight;
}).then(function () {
  eq([apiCalls.length, book.planned && book.planned.drop.name], [4, '三'], '下一轮再试，成了');

  // 每轮都下（暴雨）
  fresh(); book.every = 1; tavern.chat = [floor(true, '你好')];
  apiReply = drop('甲');
  rainStart();
  return rainFlight;
}).then(function () {
  apiReply = drop('乙');
  round();
  return rainFlight;
}).then(function () {
  eq([book.active.name, book.used, book.planned.drop.name], ['甲', true, '乙'], '间隔 1：第一场刚落下，下一场已经备好');
  apiReply = drop('丙');
  rainOnUserMessage();
  eq([book.active.name, book.drops.length, book.drops[0].name, injected.indexOf('调子') > 0], ['乙', 1, '甲', true], '你发言：上一场退场、下一场贴上，同一瞬间完成');
  rainOnAiMessage();
  return rainFlight;
}).then(function () {
  eq(book.planned.drop.name, '丙', '每轮一场，一场接一场');

  // 现在下一场：备着的作废，没落过的被换掉
  apiReply = drop('点播');
  rainNow();
  return rainFlight;
}).then(function () {
  eq([book.active.name, book.planned, book.drops.map(function (d) { return d.name; }).join(','), book.active.round], ['点播', null, '甲,乙', 3], '现在下一场：台上落过的先记账，备着的作废，新的当场贴上');
  apiReply = drop('再点');
  rainNow();
  return rainFlight;
}).then(function () {
  eq([book.active.name, book.drops.length, logs.some(function (l) { return /「点播」还没落下就被换掉了/.test(l); })], ['再点', 2, true], '台上那场还没落过就被换：不记进雨迹');

  // 这一场不要
  rainSkip();
  eq([book.active, injected, book.on, book.drops.length], [null, '', true, 2], '这一场不要：撤下，雨没停，没落过的不记账');

  // 盲淋的提示不剧透
  book.blind = true; toasts = [];
  apiReply = drop('秘密的一场');
  rainNow();
  return rainFlight;
}).then(function () {
  eq(toasts.some(function (t) { return t.indexOf('秘密的一场') >= 0; }), false, '盲淋：弹出的提示不带这一场的名字');
  book.blind = false;

  // 雨停时飞在路上的那一场：作废
  apiReply = drop('迟到的');
  rainNow();
  var flight = rainFlight;
  rainStop();
  eq([book.on, injected, book.active], [false, '', null], '雨停：撤下，停止');
  return flight;
}).then(function () {
  eq([book.active, book.planned, book.on], [null, null, false], '雨停之后落地的那一场作废');
  var n = apiCalls.length;
  round(); round(); round();
  eq([apiCalls.length, book.s_round], [n, book.s_round], '雨停了：不数轮，不问');

  // 停了又开：轮数接着数
  var before = book.s_round, had = book.drops.length;
  apiReply = drop('重开');
  rainStart();
  return rainFlight.then(function () {
    eq([book.s_round, book.active.round, book.drops.length], [before, before + 1, had], '有雨迹的重开：轮数接着数，雨迹不动');
  });
}).then(function () {
  // 切聊天：飞在路上的作废，绝不写进别的聊天
  apiReply = drop('串场的');
  rainNow();
  var flight = rainFlight;
  var keep = book.active.name;
  chatTok = 'B';
  return flight.then(function () {
    eq(book.active.name, keep, '切聊天：落地的那一场作废，不写进别的聊天');
    chatTok = 'A';
  });
}).then(function () {
  // 切回来：现场还原；总闸拉着只清不挂
  injected = '';
  rainOnChatChanged();
  eq(injected.indexOf('【剧情雨') === 0, true, '切回这个聊天：台上那场重新贴上');
  on = false; injected = '残留';
  rainOnChatChanged();
  eq(injected, '', '总闸拉着：只清不挂');
  var n = apiCalls.length;
  rainStart(); rainNow();
  eq(apiCalls.length, n, '总闸拉着：开雨、现在下一场都拦在门口');
  on = true;

  // 秘密后改：贴之前再查一遍
  secret = book.active.text.slice(0, 12) + '后面还有'; storyObj.hidden_secret = secret; logs = [];
  rainInjectActive();
  eq([injected, /和第一幕的秘密重合/.test(logs[0])], ['', true], '秘密后改撞上了台上这场：空着不贴，报错上墙');
  secret = ''; storyObj.hidden_secret = '';
  rainInjectActive();
  eq(injected.indexOf('【剧情雨') === 0, true, '改干净了照常贴上');

  // 没连接：留痕，雨还开着，下一轮再试
  fresh(); tavern.chat = [floor(true, '你好')];
  apiReply = new Error('God连接未配置。请到本页「连接」一节填写');
  rainStart();
  return rainFlight;
}).then(function () {
  eq([book.on, book.active, /✗ God 没下成这一场：God连接未配置/.test(logs[logs.length - 1]), toasts.length], [true, null, true, 1], '第一场没下成：雨还开着，报错给人看');

  // v3.18 骰子进了真实的一场：请求里是掷出的调子，落下来的调子以骰子为准
  fresh(); tavern.chat = [floor(true, '你好')]; sets.rain_presets = []; sets.rain_no_builtin = false;
  book.tones = ['天马行空', '搞笑']; book.dice = true;
  apiReply = drop('一场', { tone: '狗血' });   // God 自己填了别的调子
  rainStart();
  return rainFlight;
}).then(function () {
  var rolledName = book.last_roll;
  eq([['天马行空', '搞笑'].indexOf(rolledName) >= 0, apiCalls[0].user.indexOf('骰子掷出来的，不由你选，也不要换）：' + rolledName) > 0, book.active.tone], [true, true, rolledName], '开雨那一场就掷了骰子；God 填了「狗血」不算数，落下来的调子是骰子掷的');
  eq([injected.indexOf('调子：' + rolledName) > 0, logs.some(function (l) { return l === '🎲 骰子掷出：' + rolledName + '。这一场 God 照这个调子写。'; })], [true, true], '演员耳边的调子也是骰子掷的；掷出什么记进日志');
  apiReply = drop('第二场');
  rainNow();
  return rainFlight;
}).then(function () {
  eq([['天马行空', '搞笑'].indexOf(book.active.tone) >= 0, apiCalls[1].user.indexOf('骰子掷出来的，不由你选，也不要换）：' + book.active.tone) > 0], [true, true], '「现在下一场」也掷骰子');
  eq(apiCalls.length, 2, '骰子不多花一次模型调用');
  book.dice = false;

  // v3.17 萤火之罩开着：雨歇着，进度原地不动
  fresh(); tavern.chat = [floor(true, '你好')];
  apiReply = drop('罩前的一场');
  rainStart();
  return rainFlight;
}).then(function () {
  eq(injected.indexOf('罩前的一场') > 0, true, '（先让雨下着，台上有一场）');
  storyObj.mist_book = { on: true };
  rainInjectActive();
  eq(injected, '', '罩一开：耳边那一场撤下');
  var snap = JSON.stringify([book.s_round, book.active.name, book.used, book.drops.length]);
  var n = apiCalls.length;
  round(); round(); round(); round();
  eq([JSON.stringify([book.s_round, book.active.name, book.used, book.drops.length]), apiCalls.length, injected], [snap, n, ''], '罩开着走了四轮：雨不数轮、不退场、不问 God、不贴');
  toasts = [];
  rainNow();
  eq([apiCalls.length, /萤火之罩开着/.test(toasts[0])], [n, true], '罩开着点「现在下一场」：拦下，说明原因');
  book.on = false; rainStart(); book.on = true;
  eq(apiCalls.length, n, '罩开着点「开雨」：同样拦下');
  storyObj.mist_book.on = false;
  rainInjectActive();
  eq(injected.indexOf('罩前的一场') > 0, true, '收罩：那一场原样贴回来');
  round();
  eq([book.s_round, book.used], [1, true], '收罩后从原地接着走');
  delete storyObj.mist_book;

  // 清空雨迹
  book.drops = [{ name: 'x', text: 'y' }]; book.taste = '留着'; book.tones = ['搞笑']; book.every = 2;
  var ep = book.epoch;
  rainReset();
  var nb = storyObj.rain_book;
  eq([nb.drops.length, nb.on, nb.taste, nb.tones, nb.every, nb.epoch > ep], [0, false, '留着', ['搞笑'], 2, true], '清空雨迹：雨停，口味与间隔保留');

  // 删楼后重下（v3.19）：这一场落下的那一轮被删了——账上记着「落过」，正文里却没有这件事了
  on = true; rainFlight = null; storyObj = { rain_book: null };
  book = blankRainBook(); book.on = true; book.every = 99; book.s_round = 3; logs = []; toasts = []; injected = '';
  stageDrop(book, { id: 'r1', name: '债主上门', tone: '狗血', text: '有人挺着肚子敲门', seed: '她说孩子是他的' }, '', 4);
  rainOnUserMessage(); rainOnAiMessage();
  eq([book.active.name, book.used], ['债主上门', true], '这一场随回复落下了');
  rainRedo();
  eq([book.active.name, book.used, book.drops.length, injected.indexOf('有人挺着肚子敲门') >= 0, /重下一次/.test(logs[logs.length - 1])], ['债主上门', false, 0, true, true], '重下：当它没落过，还贴在耳边，日志留痕');
  rainOnUserMessage();
  eq([book.active && book.active.name, book.drops.length, injected.indexOf('有人挺着肚子敲门') >= 0], ['债主上门', 0, true], '删掉重发的那一条：不退场、不记账，雨还贴着');
  rainOnAiMessage(); rainOnUserMessage();
  eq([book.active, book.drops.length, book.drops[0].name, injected], [null, 1, '债主上门', ''], '这回真随回复落过了才记进雨迹，只记一次');
  rainRedo();
  eq([book.active.name, book.used, book.drops.length, injected.indexOf('有人挺着肚子敲门') >= 0, book.active.seed], ['债主上门', false, 0, true, '她说孩子是他的'], '已经记进雨迹的那一场：请回台上，从雨迹里划掉，后手还在');
  toasts = []; rainRedo();
  eq([/没有可以重下/.test(toasts[0]), book.active.name], [true, '债主上门'], '台上那场还没落过：没什么可重下的，原样不动');
  book.used = true; storyObj.mist_book = { on: true }; toasts = [];
  rainRedo();
  eq([book.used, /罩开着/.test(toasts[0])], [true, true], '萤火之罩开着：雨歇着，不重下');
  storyObj.mist_book = null; book.on = false; toasts = []; rainRedo();
  eq([book.used, /雨没在下/.test(toasts[0])], [true, true], '雨停着：不重下');

  console.log(fails ? ('\n' + fails + ' FAILED') : '\nALL PASS');
  process.exit(fails ? 1 : 0);
}).catch(function (e) { console.log('✗ 测试自己炸了：', e && e.stack || e); process.exit(1); });
