// 轻量回归。加载完整的插件闭包，只用假酒馆替换启动、界面和模型。
var fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
var src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
var cut = src.lastIndexOf('    if (document.readyState');
assert(cut > 0);
var ok = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); ok++; console.log('✓',name); }
    catch (e) { failed++; console.error('✗',name,e); }
}
function setup() {
    var ctx = { chatMetadata:{}, extensionSettings:{}, chat:[{mes:'她答应了。',swipe_id:0}], getCurrentChatId:function(){return 'A';} };
    var out = { api:0, logs:[], air:{}, timers:0, paints:0 }, panel = { style:{display:'none'} };
    var document = { getElementById:function(id){return id === 'lcl2_panel' ? panel : null;} };
    function $(sel) { if (sel !== '#lcl2_floater') out.paints++; return {length:0}; }
    var inject = [
        'out.f = {story,settings,bindChatEvents,packBoard,unpackBoard,fillPromptVars,firstByOrder,usedCount,stepBook,stepInjectCurrent,actBook,actOnUserMessage,actOnAiMessage,askPilot,cleanMessageText,recentStoryText,storyDigest,floorSummary,vetClues,vetHabitLine,actLeak,sceneLeak,domeCaseLeak,forbidLeakCheck,scrubSecrets,injectText,regateOnAir,renderPanel,renderStepPanel,renderActPanel,renderMistPanel,renderRainPanel,renderBumpPanel,readFormIntoSettings,noteOnAir,renderLogSoon,renderUsageSoon};',
        'out.flight = function(){return pilotFlight;};',
        'callSmallApi=function(){out.api++; return Promise.resolve(out.reply);};',
        'toast=function(){}; actLog=log=function(msg){out.logs.push(msg);};',
        'actInjectText=function(){}; applyInjection=function(txt){out.air.clue=txt;};',
        'stepInject=function(txt){out.air.step=txt;};'
    ].join('\n');
    new Function('SillyTavern','document','$','out','setTimeout',src.slice(0,cut)+inject+'\n}());')(
        {getContext:function(){return ctx;}},document,$,out,function(){out.timers++;});
    var events={};
    ctx.eventSource={on:function(k,fn){ (events[k]||(events[k]=[])).push(fn); }};
    ctx.eventTypes={MESSAGE_SENT:'send',MESSAGE_RECEIVED:'recv',MESSAGE_SWIPED:'swipe',MESSAGE_EDITED:'edit',MESSAGE_DELETED:'delete',CHAT_CHANGED:'chat'};
    out.fire=function(k){events[k].forEach(function(fn){fn();});};
    out.ctx=ctx;out.panel=panel;out.st=out.f.story();out.cfg=out.f.settings();return out;
}
function pilot() {
    var e=setup(), b=e.f.actBook();
    Object.assign(b,{locked:true,pilot:'pilot',pilot_min:1,current_idx:0,s_round:3,act_entered_round:1,
        acts:[{id:'a',name:'誓言',done:'她答应',play:'相见',rounds:9},{id:'b',name:'婚礼',play:'庭院',done:'散场'}]});
    e.b=b;e.reply='DONE\n她答应了。';return e;
}
(async function(){
    await test('未启用的五个模块不在普通收发时新建账本',function(){
        var e=setup();e.f.bindChatEvents();
        for (var i=0;i<20;i++){ e.fire('send');e.fire('recv'); }
        assert.deepEqual(Object.keys(e.st).filter(k=>k.endsWith('_book')),[]);
        assert.equal(e.timers+e.paints+e.api,0);
    });
    await test('总闸关闭不推进，恢复后只跑点亮的线索，按指定顺序发送',function(){
        var e=setup();e.f.bindChatEvents();
        e.st.status='lit';e.st.clock.next_due=1;e.st.clock.order=['missing','b','a'];
        e.st.clues=[{id:'a',text:'茶还温着'},{id:'b',text:'门开了'}];
        e.cfg.enabled=false;e.fire('send');assert.equal(e.st.clock.round,0);
        e.cfg.enabled=true;e.fire('send');e.fire('recv');assert.equal(e.st.clock.active_id,'b');
        assert.equal(e.st.clues[1].delivered_count,1);assert.match(e.air.clue,/门开了/);
        e.fire('send');assert.equal(e.st.clock.cursor,1);assert.equal(e.st.clock.active_id,null);
        assert.equal(e.timers+e.paints+e.api,0);
    });
    await test('长聊只拼一次旧楼，限额、顺序、最近正文与记忆不变',function(){
        var e=setup(), joins=0, orig=Array.prototype.join, d;
        e.ctx.chat=Array.from({length:3000},(_,i)=>({mes:'楼'+i+'。'+'雨'.repeat(250)}));
        e.ctx.chat[4].extra={memory:'在城中'};
        try {
            Array.prototype.join=function(delim){if(delim==='\n' && this.length>10) joins++;return orig.apply(this,arguments);};
            d=e.f.storyDigest(4,160000,40000);
        } finally {Array.prototype.join=orig;}
        assert.equal(joins,1);assert.equal(d.stats.cap,120);
        assert.equal(d.digest.split('\n').length+d.stats.dropped,2996);
        assert.ok(d.digest.length<=160000 && d.digest.length>159870);
        assert.ok(d.digest.includes('楼2995。') && !d.digest.includes('楼2996。'));
        assert.equal(d.recent.split('\n').length,4);assert.equal(d.memory,'在城中');
    });
    await test('关着面板只管浮标，不重画四页，不安排日志、用量或耳边刷新',function(){
        var e=setup(), f=e.f;
        f.renderPanel();f.renderActPanel();f.renderStepPanel();f.renderMistPanel();f.renderRainPanel();f.renderBumpPanel();
        f.renderLogSoon();f.renderUsageSoon();f.noteOnAir('test','测试',1);
        assert.equal(e.paints,0);assert.equal(e.timers,0);
        e.panel.style.display='block';f.renderPanel();assert.ok(e.paints>0);
    });
    await test('面板关着点快捷命令，不能用空表单覆盖真实连接',function(){
        var e=setup();e.cfg.api.url='test';assert.equal(e.f.readFormIntoSettings().api.url,'test');
    });
    await test('先去思考、注释和画图段，再挑正文，处理多段、属性及未闭合块',function(){
        var e=setup();e.cfg.ctx_prefer='content';
        var text='<think><content>甲</content></think><!-- <content>乙</content> --><content lang="zh">丙<draw>丁</draw></content><content>戊</content>';
        assert.equal(e.f.cleanMessageText(text),'丙\n戊');
        assert.equal(e.f.cleanMessageText('正文<THINKING>未完'),'正文');
        assert.equal(e.f.cleanMessageText('正文<draw>未完'),'正文');
        assert.equal(e.f.cleanMessageText('正文<drawer>柜子</drawer>'),'正文<drawer>柜子</drawer>');
    });
    await test('摘要和最近的正文都拒收隐藏块里的假摘要与绘图段',function(){
        var e=setup();
        var msg='<draw><摘要>假</摘要></draw><!--<摘要>错</摘要>--><摘要>真</摘要>';
        e.ctx.chat=[{mes:msg},{mes:'他拒绝了<draw>他答应了</draw>'}];
        var d=e.f.storyDigest(1,100,100);
        assert.equal(d.digest,'角色：真');assert.equal(d.recent,'角色：他拒绝了');
        assert.equal(e.f.recentStoryText(1,100).text,d.recent);
    });
    await test('四字秘密按整句保护，没写秘密或只撞部分字时正常放行',function(){
        var e=setup(), f=e.f;
        e.st.hidden_secret='她是狐狸';
        assert.ok(f.actLeak({forbid:'不要说她是狐狸'}));assert.ok(f.sceneLeak({env:'她 是狐狸'}));
        assert.equal(f.vetClues(['她是狐狸'],e.st).pass.length,0);
        assert.ok(f.vetHabitLine('她是狐狸',e.st));
        assert.equal(f.forbidLeakCheck('狐狸在山上'),null);
        e.st.hidden_secret='';assert.equal(f.forbidLeakCheck('见面'),null);
    });
    await test('短案底和诊断脱敏，包括空白、交叠与混合长度',function(){
        var e=setup();e.st.mist_book={casefile:{truth:'他是凶手'}};
        assert.ok(e.f.domeCaseLeak('信上写他 是凶手'));
        assert.equal(e.f.scrubSecrets('她 是狐狸和我是谁呀',['她是狐狸','狐狸和我是谁呀']),'█ ████████');
    });
    await test('真相保护词独立保留，覆盖幕、线索、台上重检，未设置秘密也能用',function(){
        var e=setup();e.st.protected_words=['玉袖扣'];
        assert.ok(e.f.actLeak({play:'玉 袖扣'}));assert.equal(e.f.vetClues(['玉袖扣'],e.st).pass.length,0);
        e.st.status='lit';e.st.clock.active_id='a';e.st.clues=[{id:'a',text:'玉袖扣',delivered_count:0}];
        e.f.regateOnAir();assert.equal(e.air.clue,'');assert.equal(e.st.clock.active_id,null);
        assert.equal(e.f.usedCount(e.st),0);assert.equal(e.st.clues[0].blocked,true);
        e.st.protected_words=[];e.f.regateOnAir();assert.equal(e.st.clues[0].used,false);
    });
    await test('保护词只随第一幕搬家，禁词变量里没有它，老剧本可读',function(){
        var e=setup(),f=e.f;e.st.protected_words=['玉袖扣'];e.st.banned_words=['狐狸'];
        var pack=f.packBoard(null,null,e.st), board=f.unpackBoard(pack);
        assert.deepEqual(board.veil.protected_words,['玉袖扣']);
        assert.ok(!f.fillPromptVars('{{禁词}}',e.st).includes('玉袖扣'));
        var old=JSON.parse(pack);delete old.veil.protected_words;old.veil.secret='隐秘';
        assert.deepEqual(f.unpackBoard(JSON.stringify(old)).veil.protected_words,[]);
    });
    await test('步骤连带上一步的名字也要重查',function(){
        var e=setup(),s=e.f.stepBook();e.st.protected_words=['玉袖扣'];
        s.on=true;s.steps=[{name:'玉袖扣',text:'第一步'},{name:'花园',text:'摘一朵花'}];s.cursor=1;
        e.f.stepInjectCurrent();assert.equal(e.air.step,'');
        s.steps[0].name='雨夜';e.f.stepInjectCurrent();assert.match(e.air.step,/雨夜/);
    });
    await test('收到滑动事件当场撤判，换回原文也不会复活旧裁决',async function(){
        var e=pilot();e.f.bindChatEvents();e.fire('recv');await e.flight();assert.equal(e.b.pilot_verdict.done,true);
        e.ctx.chat[0].swipe_id=1;e.fire('swipe');assert.equal(e.b.pilot_verdict.stale,true);
        e.ctx.chat[0].swipe_id=0;e.fire('recv');e.fire('send');assert.equal(e.b.current_idx,0);assert.equal(e.api,1);
    });
    await test('回复还没判完就发了下一轮，迟到裁决不能覆盖新轮',async function(){
        var e=pilot();e.f.askPilot(false);e.f.actOnUserMessage();await e.flight();assert.equal(e.b.pilot_verdict,null);
    });
    for (const kind of ['左右滑','同文换回复','编辑','删除','裁决晚到','改到位条件']) {
        await test(kind+'后旧 DONE 不翻幕，不追加自动请求',async function(){
            var e=pilot(), f=e.f, msg=e.ctx.chat[0];
            f.askPilot(false);var pending=e.flight();
            if(kind!=='裁决晚到') await pending;
            if(kind==='改到位条件') e.b.acts[0].done='她已经进门';
            else if(kind==='删除')e.ctx.chat.pop();
            else { if(kind!=='编辑')msg.swipe_id=1; if(kind!=='同文换回复')msg.mes='她拒绝了。'; }
            f.actOnAiMessage();await pending;await e.flight();
            e.ctx.chat.push({is_user:true,mes:'继续'});f.actOnUserMessage();
            assert.equal(e.b.current_idx,0);assert.equal(e.api,1);
        });
    }
    await test('同回复的生图尾巴不改变裁决，照常推进',async function(){
        var e=pilot();e.f.askPilot(false);await e.flight();
        e.ctx.chat[0].mes+='\n<draw>一张图</draw>';e.ctx.chat.push({is_user:true,mes:'好'});
        e.f.actOnUserMessage();assert.equal(e.b.current_idx,1);
    });
    await test('改过以后可手动重判并正常翻页',async function(){
        var e=pilot(); e.f.askPilot(false);await e.flight();
        e.ctx.chat[0].mes='她点头同意了。';e.f.askPilot(true);await e.flight();e.f.actOnUserMessage();
        assert.equal(e.b.current_idx,1);assert.equal(e.api,2);
    });
    console.log('通过',ok,'失败',failed);if(failed)process.exitCode=1;
})();
