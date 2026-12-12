// 用完整插件闭包跑排演、真实发言和回退。只替换酒馆、DOM、网络和确认框。
const fs = require('fs'), assert = require('node:assert/strict');
const src = fs.readFileSync(require('path').join(__dirname, 'index.js'), 'utf8');
const body = src.slice(0, src.lastIndexOf('    if (document.readyState')) + [
    'out.f = {story,settings,actBook,stepBook,rainBook,bumpBook,mistBook,previewRound,onAirRows,',
    'beforeTurn,deskFor,turnPoint,restoreTurn,injectText,actInjectText,stepInjectCurrent,regateOnAir,',
    'rainInjectActive,bumpInjectActive,mistInjectScene,domeInjectEvent,pilotSource,fireBrief,bindChatEvents};',
    'out.inspect = function(){return {desk:turnDesk, alerts:alerts, memo:onAirMemo, trial:rehearsal};};',
    'out.busy = function(v){planFlight=v;};',
    'out.breakPreview = function(){onUserMessage=function(){throw Error("simulation failed");};};',
    '}());'
].join('\n');

function sandbox() {
    const events = {}, out = { api:0, paints:0, saves:0, writes:0, timers:0, confirmed:0, notices:[] };
    const c = {chatMetadata:{},chat:[{mes:'红伞下。'}],extensionSettings:{},extensionPrompts:{},chatId:'A',
        eventSource:{on(k,fn){(events[k] ||= []).push(fn);}},eventTypes:{},
        saveMetadataDebounced(){out.saves++;}, saveSettingsDebounced(){out.saves++;},
        setExtensionPrompt(k,v,role,depth){out.writes++;c.extensionPrompts[k]={value:v,depth};}
    };
    for(const k of ['MESSAGE_SENT','MESSAGE_RECEIVED','MESSAGE_SWIPED','CHAT_CHANGED','MESSAGE_DELETED','GENERATION_STARTED','GENERATION_ENDED','GENERATION_STOPPED']) c.eventTypes[k]=k;
    const note=m=>out.notices.push(m);
    const win={confirm(m){out.confirmed++;out.question=m;return !out.cancel;},toastr:{warning:note,success:note,info:note,error:note}};
    const doc={getElementById(id){return id==='lcl2_panel'?{style:{display:'none'}}:null;}};
    function $(k){if(k!=='#lcl2_floater')out.paints++;return {length:0,hide(){},empty(){}};}
    new Function('SillyTavern','document','window','$','out','setTimeout','fetch',body)(
        {getContext:()=>c},doc,win,$,out,()=>++out.timers,()=>{out.api++;throw Error('不应联网');});
    const f=out.f;
    f.bindChatEvents();out.ctx=c;out.s=f.story();out.cfg=f.settings();
    out.emit=(k,...args)=>events[k].forEach(fn=>fn(...args));
    out.send=()=>out.emit('MESSAGE_SENT');
    out.desk=()=>f.deskFor(out.s,true);
    out.pin=()=>{out.desk().manual=f.turnPoint(out.s);};
    out.state=()=>JSON.stringify([c.chatMetadata,c.extensionSettings,c.chat,c.extensionPrompts,out.notices,
        out.saves,out.writes,out.api,out.timers,out.paints,out.inspect().memo,out.inspect().alerts]);
    return out;
}
function lit(e) {
    Object.assign(e.s,{status:'lit',clues:[{id:'a',text:'遇见白鸟',used:false,delivered_count:0},{id:'b',text:'把信递给他',used:false,delivered_count:0}]});
    e.s.clock.order=['b','a'];e.s.config.interval=1;return e;
}
function scene(e) {
    const f=e.f;
    Object.assign(f.actBook(),{locked:true, pilot:'clock',current_idx:0,s_round:1,act_entered_round:1,
        acts:[{id:'a',name:'初识',play:'相逢',rounds:1},{id:'b',name:'重逢',play:'换一把雨伞',rounds:4}]});
    Object.assign(f.stepBook(),{on:true,cursor:0,used:true,s_round:1,steps:[
        {id:'x',name:'进门',text:'进屋',fired_round:0},{id:'y',name:'上楼',text:'去楼上'}]});
    Object.assign(f.rainBook(),{on:true,s_round:2,active:{id:'r',name:'上场雨',text:'电话铃响'},used:true,
        planned:{for_round:2,drop:{id:'r2',name:'第二场雨',text:'钥匙丢了'}}});
    Object.assign(f.bumpBook(),{on:true,s_round:2,planned:{for_round:2,bump:{id:'m',name:'钱不够',text:'少两元'}}});
    f.regateOnAir();
    return e;
}
function dome(e) {
    Object.assign(e.f.mistBook(),{on:true,current_idx:0,scenes:[{id:'s0',name:'旅馆',env:'旧房子'}],
        event:{id:'q',kind:'线索',text:'纸条'},event_used:true,s_round:3,
        planned:{for_round:3,scene:{id:'s1',name:'庭院',env:'竹林'},recap:'从前'}});
    e.f.regateOnAir();return e;
}
let ok=0;
function test(name,fn){fn();ok++;console.log('✓',name);}
test('排演不写真实账本、注入口、页面、浮标、日志、设置、计时器或网络',()=>{
    const e=scene(lit(sandbox())), before=e.state();
    const a=e.f.previewRound(),b=e.f.previewRound();
    assert.deepEqual(a,b);assert.equal(e.state(),before);assert.equal(e.inspect().trial,null);assert.equal(a.close,2);
});
test('排演与下一条实际发言一致，按序选牌、翻幕、换步，雨优先于坎',()=>{
    const e=scene(lit(sandbox())), report=e.f.previewRound();
    e.send();const live=e.f.onAirRows(e.s).filter(r=>r.on);
    assert.deepEqual(report.rows.filter(r=>r.text).map(r=>r.text),live.map(r=>r.text));
    assert.equal(e.s.clock.active_id,'b');assert.equal(e.s.act_book.current_idx,1);
    assert.equal(e.s.step_book.cursor,1);assert.equal(e.s.rain_book.active.id,'r2');assert.equal(e.s.bump_book.active,null);
});
test('开罩时不提前换雨或立坎，换处、旧事件和记录都可复原',()=>{
    const e=dome(scene(sandbox()));e.pin();const a=e.f.previewRound();
    assert.ok(JSON.stringify(a).includes('庭院'));assert.ok(!JSON.stringify(a).includes('钥匙丢了'));
    e.send();const mb=e.s.mist_book;assert.equal(mb.scenes.length,2);assert.equal(mb.events.length,1);assert.equal(e.s.rain_book.s_round,2);
    e.f.restoreTurn('manual');assert.equal(mb.scenes.length,1);assert.equal(mb.events.length,0);assert.equal(mb.event.text,'纸条');
    assert.equal(mb.scenes[0].recap,undefined);assert.equal(mb.planned.scene.name,'庭院');
});
test('盲玩、盲淋、随身须知和未公开的秘密不出现在排演结果里',()=>{
    const e=scene(lit(sandbox()));e.s.config.author_mode=false;e.s.rain_book.blind=true;
    e.s.act_book.brief='过去的秘密';e.s.act_book.brief_rounds=3;e.f.fireBrief();
    e.s.hidden_secret='月色的秘密';
    const result=JSON.stringify(e.f.previewRound());
    assert.match(result,/盲玩/);assert.match(result,/盲淋/);assert.doesNotMatch(result,/把信递给他|第二场雨|钥匙丢了|过去的秘密|月色的秘密/);
});
test('预选条目重新安检，不可泄漏，也不可消耗',()=>{
    const e=lit(sandbox());e.s.protected_words=['递给他'];
    const a=e.f.previewRound();assert.ok(a.blocked);assert.equal(a.rows.length,0);assert.equal(e.s.clues[1].used,false);
});
test('排演异常也归还真实酒馆',()=>{
    const e=lit(sandbox());e.breakPreview();assert.throws(()=>e.f.previewRound(),/simulation failed/);
    assert.equal(e.inspect().trial,null);assert.equal(e.f.story(),e.s);
});
test('未启用回退时不建任何副本，不产生隐藏绘制',()=>{
    const e=lit(sandbox());e.send();assert.equal(e.inspect().desk,null);assert.equal(e.paints+e.timers,0);
});
test('自动只留三次发言前的进度，重抽、回复不建点，聊天元数据不含回退点',()=>{
    const e=lit(sandbox());e.desk().auto=true;
    for(let i=0;i<8;i++)e.send();
    e.emit('MESSAGE_RECEIVED');e.emit('MESSAGE_SWIPED');e.emit('MESSAGE_RECEIVED');
    assert.deepEqual(e.desk().recent.map(p=>p.data.clock.round),[7,6,5]);
    assert.doesNotMatch(JSON.stringify(e.ctx.chatMetadata),/recent|turnDesk/);assert.equal(e.paints+e.timers,0);
    e.f.restoreTurn('2');assert.equal(e.s.clock.round,5);assert.equal(e.desk().recent.length,0);
});
test('回退不含原文、底牌、密钥、用量、角色设置或用户大纲',()=>{
    const e=scene(lit(sandbox()));e.s.hidden_secret='底牌内容';e.cfg.api.key='某个密钥';e.s.act_book.outline='大纲内容';
    e.s.usage={special:42};e.pin();const data=JSON.stringify(e.desk().manual);
    assert.doesNotMatch(data,/底牌内容|某个密钥|大纲内容|special|红伞下|把信递给他/);
    e.send();e.s.hidden_secret='新底牌';e.s.usage.special++;e.s.clues[0].text='改后的线索';e.ctx.chat.push({mes:'新楼'});
    e.f.restoreTurn('manual');assert.equal(e.s.hidden_secret,'新底牌');assert.equal(e.s.usage.special,43);
    assert.equal(e.ctx.chat.length,2);assert.equal(e.s.clues[0].text,'改后的线索');assert.equal(e.api,0);
});
test('整局回退恢复真实注入、雨迹和队列；可以撤销，下一次发言后撤销失效',()=>{
    const e=scene(lit(sandbox()));e.emit('CHAT_CHANGED');e.pin();const a=e.f.onAirRows(e.s);e.send();
    const b=e.f.onAirRows(e.s);e.f.restoreTurn('manual');
    assert.equal(e.s.rain_book.drops.length,0);assert.equal(e.s.step_book.cursor,0);assert.equal(e.s.act_book.current_idx,0);
    assert.equal(e.s.clock.active_id,null);assert.deepEqual(e.f.onAirRows(e.s),a);
    e.f.restoreTurn('undo');assert.deepEqual(e.f.onAirRows(e.s),b);assert.equal(e.s.rain_book.drops.length,1);
    e.f.restoreTurn('manual');e.send();assert.equal(e.desk().undo,null);assert.deepEqual(e.f.onAirRows(e.s),b);
});
test('监督指示回退重发不重复，重新挂载已送达线索不提前退役',()=>{
    const e=lit(sandbox());e.s.clues=[];e.s.config.run_mode='supervise';e.s.clock.planned={for_round:1,god_text:'清晨起雾'};
    e.pin();e.send();assert.equal(e.s.clues.length,1);e.f.restoreTurn('manual');assert.equal(e.s.clues.length,0);
    e.send();assert.equal(e.s.clues.length,1);e.emit('MESSAGE_RECEIVED');e.pin();e.send();e.f.restoreTurn('manual');
    assert.equal(e.s.clock.cursor,0);assert.equal(e.s.clock.active_id,e.s.clues[0].id);assert.equal(e.s.clues[0].delivered_count,1);
});
test('旧点遇到新保护词重新安检，回退不能绕过新底牌',()=>{
    const e=lit(sandbox());e.send();e.pin();e.s.protected_words=['把信'];e.f.restoreTurn('manual');
    assert.equal(e.s.clock.active_id,null);assert.equal(e.s.clues[1].blocked,true);
    assert.ok(!e.f.onAirRows(e.s).some(r=>r.on));
});
test('跨聊天、改剧本、揭底、总闸关闭、生成中、后台规划中和取消都拒绝覆盖',()=>{
    for (const kind of ['chat','id','edit','truth','off','generating','busy','cancel']) {
        const e=scene(lit(sandbox()));e.pin();e.send();
        if(kind==='chat')e.emit('CHAT_CHANGED');
        if(kind==='id')e.ctx.chatId='B';
        if(kind==='edit')e.s.step_book.steps[0].id='other';
        if(kind==='truth')e.s.reveal_at='now';
        if(kind==='off')e.cfg.enabled=false;
        if(kind==='generating')e.emit('GENERATION_STARTED','normal',{},false);
        if(kind==='busy')e.busy(true);
        if(kind==='cancel')e.cancel=true;
        const before=JSON.stringify(e.ctx);e.f.restoreTurn('manual');assert.equal(JSON.stringify(e.ctx)===before,true,kind);
        if(kind==='chat'||kind==='id')assert.equal(e.inspect().desk,null);
    }
});
test('最后一步走完也能回到演出中，手动点可反复用，重新演不污染旧点',()=>{
    const e=scene(sandbox()),sb=e.s.step_book;sb.cursor=1;sb.used=true;e.pin();
    for(let i=0;i<2;i++){
        e.send();assert.equal(sb.finished,true);assert.equal(sb.on,false);
        e.f.restoreTurn('manual');assert.equal(sb.on,true);assert.equal(sb.cursor,1);assert.equal(sb.used,true);
        assert.equal(e.s.rain_book.planned.drop.round,undefined);
    }
});
test('排演和回退均复核领航员判断，旧回复已变不会翻幕',()=>{
    const e=scene(sandbox()),ab=e.s.act_book;ab.pilot='pilot';ab.acts[0].rounds=9;
    ab.pilot_verdict={done:true,source:e.f.pilotSource(ab),act_idx:0,for_round:1};e.pin();
    assert.match(JSON.stringify(e.f.previewRound()),/换一把雨伞/);
    e.ctx.chat[0].mes='没见过面';assert.doesNotMatch(JSON.stringify(e.f.previewRound()),/换一把雨伞/);
    assert.equal(ab.pilot_verdict.done,true);e.send();assert.equal(ab.current_idx,0);
    e.f.restoreTurn('manual');assert.equal(ab.pilot_verdict.stale,true);assert.equal(e.api,0);
});
test('手动须知回退需明示，须知内容变更则整局都不覆盖',()=>{
    const e=scene(sandbox()),ab=e.s.act_book;ab.brief='错过的约定';ab.brief_rounds=3;e.f.fireBrief();e.pin();
    e.send();e.f.restoreTurn('manual');assert.match(e.question,/随身须知/);assert.equal(ab.brief_left,3);
    e.send();ab.brief='改过的约定';let round=ab.s_round;
    e.f.restoreTurn('manual');assert.equal(ab.s_round,round);assert.equal(ab.brief_left,2);
});
test('关着总闸不可排演，生成结束后恢复可用，撤销回退也归还原来的自动点',()=>{
    const e=lit(sandbox());e.cfg.enabled=false;assert.throws(()=>e.f.previewRound(),/总闸/);e.cfg.enabled=true;
    e.desk().auto=true;e.send();e.send();e.emit('GENERATION_STARTED');assert.equal(e.f.previewRound().pending,true);
    e.emit('GENERATION_ENDED');e.f.restoreTurn('0');assert.equal(e.s.clock.round,1);
    e.f.restoreTurn('undo');assert.equal(e.s.clock.round,2);assert.equal(e.desk().recent.length,2);
});
console.log(ok+' 项通过');
