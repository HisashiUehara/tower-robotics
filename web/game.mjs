import {corners, parts, bundles, clamp, foundation, deflection, settle, Logistics, footingGreen, FOUNDATION_TOL, TILT_TOL, AIM_TOL, TORQUE_PERIOD} from './model.mjs';
import {loadSiteView} from './site-view.mjs';
const $=id=>document.getElementById(id);
const money=new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY'});
const stages=['基礎','搬入','組立','本締め','点検','精算'];
let s, view, angle=0, prev=performance.now(), noticeUntil=0;
const smooth = x => x*x*(3-2*x);
const sampleNormal = () => Math.sqrt(-2*Math.log(Math.max(Number.MIN_VALUE,Math.random())))*Math.cos(2*Math.PI*Math.random());
const selectPair = (start,count,p) => {
  const a=Math.floor(Math.random()*count),b=(a+1+Math.floor(Math.random()*(count-1)))%count;
  return new Set(Math.random()<p?[a+start,b+start]:[a+start]);
};
const fresh=()=>({mode:'title', stage:0, elapsed:0, phase:0, i:0, part:0, wind:4, stopped:false, fast:false,
  foot:corners.map(()=>[0,0].map(()=>Math.round((7+Math.random()*8)*(Math.random()<.5?-1:1)))),
  placed:new Set(),wrong:new Set(),guys:new Set(),order:[],groups:[],violations:0,deformed:0,rework:0,hits:0,replaced:0,
  issues:selectPair(4,12,.35),exposure:0,counted:false,deformCounted:false,gusts:[],windPhase:Array.from({length:3},()=>Math.random()*Math.PI*2)});
const part=()=>parts[s.part];
const group=()=>s.groups[s.i];
const status=(msg)=>{$('notice').textContent=msg;noticeUntil=performance.now()+3800};
const mode=(m,stage=s.stage)=>{Object.assign(s,{mode:m,stage,phase:0});render()};
const button=(text,action,primary=false)=>{const b=document.createElement('button');b.textContent=text;
  if(primary)b.classList.add('primary');b.onclick=action;return b};
const paragraph=(text,cls)=>{const p=document.createElement('p');p.className=cls;p.textContent=text;return p};
const checkModes=['material','swing','aim','check','set','robot_bolt','torque'];
const active=()=>!['title','result'].includes(s.mode);
const work=()=>checkModes.includes(s.mode);
const canAccelerate=()=>['pour','backfill','haul','material','set','robot_bolt'].includes(s.mode);
function render(){
  const box=$('content');box.replaceChildren();
  $('stages').replaceChildren(...stages.map((name,i)=>{const el=document.createElement('span');el.className='step';el.textContent=`${i+1} ${name}`;
    if(i===s.stage&&active())el.setAttribute('aria-current','step');return el}));
  $('tools').hidden=!active();
  $('wind-stop').hidden=s.stage<2||s.stage>3;
  $('speed').hidden=!canAccelerate();
  const h=document.createElement('h2');h.id='title';box.append(h);
  let actions=document.createElement('div');actions.className='actions';
  const show=(title,detail)=>{h.textContent=title;box.append(paragraph(detail,'detail'))};
  const act=(label,fn,primary=false)=>{const b=button(label,fn,primary);actions.append(b);return b};
  const pair=(left,l,right,r)=>{
    const row=document.createElement('div');row.className='pairs';
    for(const [label,value] of [[left,l],[right,r]]){const item=document.createElement('span'),strong=document.createElement('strong');item.append(label,strong);strong.textContent=value;row.append(item)}
    box.append(row);
  };
  if(s.mode==='title'){
    show('今日の現場：基礎と1段目','あなたは現場監督。4脚の位置を合わせ、部材16本を組み、締め忘れと強風に気をつけて完工してください。');
    act('工事を始める',()=>mode('brief'),true);
  }else if(s.mode==='brief'){
    show('作業前ミーティング','まず4脚の位置を合わせ、コンクリートを打設します。次にAGVで部材を運び、クレーンとロボットで1段目を組みます。');
    box.append(paragraph('風が10 m/s以上になったら作業を止め、風が収まってから再開。最後に合いマークと検査結果を確認します。','detail'));
    act('基礎の据付へ',confirmAction,true);
  }else if(s.mode==='foot'){
    show(`基礎材の据付 ${s.i+1}/4`,'矢印で1 mmずつ調整。中央から2 mm以内が優、5 mm以内が据付の許容範囲です。');
    box.append(target(true));pair('左右のずれ',s.foot[s.i][0]+' mm','前後のずれ',s.foot[s.i][1]+' mm');
    const grade=paragraph('','detail');grade.id='foot-grade';box.append(grade);
    for(const [label,x,y] of [['←',-1,0],['→',1,0],['↑',0,-1],['↓',0,1]])act(label,()=>adjust(x,y));
    act('据え付ける',confirmAction,true);
  }else if(s.mode==='found_check'){
    const rep=foundation(s.foot);
    show('基礎寸法の検査','根開き・対角と、4脚の平均ずれを検査します。打設後に位置がわずかに動く場合があります。');
    const table=document.createElement('table');table.setAttribute('aria-label','基礎寸法');
    for(const [label,value,max] of [...rep.sides.map((v,i)=>[`根開き ${i+1}`,v,FOUNDATION_TOL]),...rep.diags.map((v,i)=>[`対角 ${i+1}`,v,FOUNDATION_TOL]),['建て入れ',rep.tilt,TILT_TOL]]){
      row(table,[label,`${value.toFixed(1)} mm`,Math.abs(value)<=max?'許容内':'許容外']);
    }
    box.append(table);act('コンクリートを打設する',confirmAction,true);
  }else if(['pour','cure','backfill'].includes(s.mode)){
    const messages={pour:['コンクリート打設','基礎をコンクリートで固定します。'],cure:['養生28日','養生期間は現場時計に含めず、スキップします。'],backfill:['埋戻し','基礎の周囲を戻し、資材を搬入できる状態にします。']};
    show(...messages[s.mode]);
  }else if(s.mode==='order'){
    show('資材の搬入順','3種類の搬入順を指定してください。主柱材から搬入すると、後の工事を始めやすくなります。');
    for(const [i,label] of bundles.entries()) { const b=act(label,()=>order(i),s.order.length===i);b.disabled=s.order.includes(i); }
    box.append(paragraph(s.order.map(i=>bundles[i]).join(' → ')||'順番を選んでください。','detail'));
    if(s.order.length)act('搬入順をやり直す',()=>{s.order=[];render()});
  }else if(s.mode==='haul'){
    show('AGVが資材を搬入中','2台が資材を運びます。橋では一車線になるため、すれ違う車は待機します。');
    const p=paragraph('','detail');p.id='haul-status';box.append(p);
  }else if(s.mode==='material'){
    show('資材の到着待ち',`${bundles[part().kind]}が届くまで作業を待機します。`);
    const p=paragraph('','detail');p.id='haul-status';box.append(p);
  }else if(s.mode==='set'){
    show(`取付け中：${part().id}`,'クレーンで部材を運び、ロボットが仮ボルトで固定します。');
  }else if(s.mode==='robot_bolt'){
    show('ロボットが本締め中','水平材・筋交いのボルトを締めます。最後に合いマークで締め忘れを確認します。');
    const p=paragraph('','detail');p.id='robot-bolt-progress';box.append(p);
  }else if(s.mode==='swing'){
    show(`介錯：主柱 ${part().id}`,'吊り荷が左右の端に来たときにロープを引くと、振れが小さくなります。中央で引くと逆効果。');
    box.append(meter());act('ロープを引く',confirmAction,true);
  }else if(s.mode==='aim'){
    show(`建て込み：主柱 ${part().id}`,'点が緑の円に入った瞬間に、主柱を下ろします。外してもやり直せます。');
    box.append(target());act('主柱を下ろす',confirmAction,true);
  }else if(s.mode==='check'){
    show('吊り荷の番号を照合','図面と同じなら許可、違うなら差し戻してください。間違って付けると精算から引かれます。');
    pair('図面の部材',part().id,'吊り荷',hooked());
    act('吊り上げを許可',confirmAction,true);act('差し戻す',reject);
  }else if(s.mode==='torque'){
    show(`本締め：${group().id}（${s.bolt+1}/2本）`,'針が緑の帯に入ったら止めます。過締めは交換、締め不足は点検で直せます。');
    box.append(meter());act('トルクを止める',confirmAction,true);
  }else if(s.mode==='marks'){
    show('合いマークを点検','マークのない箇所（○）を選んで締め直します。見落としたまま完了することもできます。');
    const grid=document.createElement('div');grid.className='bolt-list';
    grid.replaceChildren(...[...s.groups].sort((a,b)=>a.face-b.face).map(g=>{
      const b=button(`${g.id} ${g.marked?'●':'○'}`,()=>{
        if(g.marked)return;
        g.marked=true;s.elapsed+=1.2;render();status(g.id+' を締め直しました');
      });
      b.setAttribute('aria-label',g.id+(g.marked?' マーク済み':' マークなし・締め直す'));
      if(!g.marked)b.className='missing';return b;
    }));
    box.append(grid);act('点検を終えて完了検査へ',confirmAction,true);
  }else if(s.mode==='inspect'){
    show('完了検査','検査ロボットが根開き、締付け、剛性と安全の記録など、6項目を確認します。');
    const table=document.createElement('table');table.setAttribute('aria-label','検査中の結果');
    for(const [label,value,ok] of s.result.checks)row(table,[label,value,ok?'合格':'要是正']);
    box.append(table);act('精算へ',confirmAction,true);
  }else if(s.mode==='result'){
    show('完了検査・精算','工事の結果に応じて支払額が決まります。');
    box.append(paragraph(`ランク ${s.result.rank} ／ ${money.format(s.result.total)}`,'result'));
    const table=document.createElement('table');
    table.setAttribute('aria-label','検査結果');
    for(const [label,value,ok] of s.result.checks)row(table,[label,value,ok?'合格':'要是正']);
    box.append(table);
    const bill=document.createElement('details'), summary=document.createElement('summary');summary.textContent='精算の内訳';bill.append(summary);
    const t=document.createElement('table');t.setAttribute('aria-label','支払明細');
    for(const [key,value] of s.result.money)row(t,[key,money.format(value)]);
    bill.append(t);box.append(bill);act('もう一度遊ぶ',start,true);
  }
  box.append(actions);controlState();meterFrame();
}
function row(table,values){
  const tr=table.insertRow();
  values.forEach((value,i)=>{
    if(i===0){const th=document.createElement('th');th.scope='row';th.textContent=value;tr.append(th)}
    else tr.insertCell().textContent=value;
  });
}
function target(foot=false){const el=document.createElement('div');el.className=foot?'target footing-target':'target';el.setAttribute('aria-hidden','true');el.append(document.createElement('i'),document.createElement('b'));return el}
function meter(){const el=document.createElement('div');el.className='meter';el.setAttribute('aria-hidden','true');el.append(document.createElement('i'),document.createElement('b'));return el}
function controlState(){
  const b=$('wind-stop');b.textContent=s.stopped?'作業再開 [S]':'作業中止 [S]';
  b.classList.toggle('danger',s.wind>=10);
  $('speed').setAttribute('aria-pressed',String(s.fast));
  for(const b of $('content').querySelectorAll('button')){
    if(work()) b.disabled=s.stopped;
  }
}
function adjust(x,y){
  if(s.mode!=='foot')return;
  const f=s.foot[s.i];
  f[0]=clamp(f[0]+x,-25,25);f[1]=clamp(f[1]+y,-25,25);
  // Keep a touch/keyboard control focused through repeated adjustments.
  const values=$('content').querySelectorAll('.pairs strong');
  values[0].textContent=f[0]+' mm';values[1].textContent=f[1]+' mm';s.badConfirmed=false;meterFrame();
}
function order(i){
  if(s.mode!=='order'||s.order.includes(i))return;
  s.order.push(i);
  if(s.order.length===3){s.logistics=new Logistics(s.order);mode('haul');return}render();
}
function launchPart(){
  if(!s.logistics.arrived.includes(part().kind)){mode('material',2);return}
  if(part().kind===0){s.amp=5+.5*s.wind;s.tries=0;mode('swing',2)}
  else mode('check',2);
}
function installPart(){
  const p=part();
  s.placed.add(p.id);
  if(p.kind!==0&&Math.abs(foundation(s.foot).sides[p.face])>4){
    s.rework++;s.elapsed+=2.5;status('基礎のずれで孔が合いません。リーマ通しで調整しました。');
  }
  if(++s.part<parts.length){launchPart();return}
  const missing=selectPair(4,24,.3);
  s.groups=parts.flatMap(p=>p.kind===0?[{id:p.id+' 継手',face:p.face,marked:false}]:
    (p.kind===1?['左','右']:['下','上']).map(side=>({id:p.id+'-'+side,face:p.face,marked:false})));
  Object.assign(s,{i:0,bolt:0,torqueOK:true,robotBolt:0,missing});
  mode('robot_bolt',3);
}
function beginErection(){
  const at=s.elapsed+28+27*Math.random();
  s.gusts=[{at,peak:12+2*Math.random(),ramp:6,hold:14}];
  if(Math.random()<.6)s.gusts.push({at:at+45+35*Math.random(),peak:7.5+1.5*Math.random(),ramp:5,hold:8});
  launchPart();
}
function hooked(){
  const p=part();
  if(!s.issues.has(s.part))return p.id;
  return p.kind===1?'H'+((p.face+1)%4+1):p.id.slice(0,-1)+(p.id.endsWith('a')?'b':'a');
}
function start(){s=fresh();$('notice').textContent='';render()}
function reject(){
  if(s.mode!=='check'||s.stopped)return;
  s.elapsed+=1.5;
  status(part().id===hooked()?'図面どおりでした。照合の分だけ時間を使いました。':'差し戻し成功。正しい部材に掛け替えました。');
  mode('set');
}
const swing=()=>Math.sin(s.phase*2*Math.PI/1.7);
function beginAim(){s.aimPhase=[Math.random()*Math.PI*2,Math.random()*Math.PI*2];mode('aim')}
const aim=()=>{const a=(16+s.wind)*.8**s.tries,t=s.phase,p=s.aimPhase??[0,0];return [a*Math.sin(2*t+p[0]),.5*a*Math.sin(4*t+2*p[0])+.3*s.wind*Math.sin(.3*t+p[1])]};
const torque=()=>1.5*((s.phase%TORQUE_PERIOD)/TORQUE_PERIOD);
function confirmAction(){
  if(s.stopped)return;
  switch(s.mode){
    case 'title':mode('brief');break;
    case 'brief':mode('foot');break;
    case 'foot':
      if(Math.hypot(...s.foot[s.i])>FOUNDATION_TOL&&!s.badConfirmed){
        s.badConfirmed=true;status('許容5 mmを超えています。再度押すと、この位置で固定します。');break;
      }
      s.badConfirmed=false;
      if(++s.i===4)mode('found_check'); else render();
      break;
    case 'found_check':
      s.foot=s.foot.map(p=>p.map(x=>x+.5*sampleNormal()));
      mode('pour');break;
    case 'swing':
      if(Math.abs(swing())>=.65){s.amp*=.42;status('介錯成功。振れが小さくなりました。');if(s.amp<2.5)beginAim()}
      else{s.amp*=1.25;status('振れの端で引いてください。')}
      break;
    case 'aim':
      if(Math.hypot(...aim())<=AIM_TOL){mode('set');status('建て込み成功。シノ打込み・仮ボルトへ。')}
      else{s.tries++;s.rework++;status('孔が合いませんでした。緑の円を狙って再挑戦。')}
      break;
    case 'check':
      if(hooked()!==part().id){s.wrong.add(part().id);status('番号の違う部材を取り付けました。')}
      mode('set');break;
    case 'torque':{
      const v=torque();
      if(v>1.12){s.replaced++;s.phase=0;status('過締め：ボルトを交換しました。');return}
      s.torqueOK&&=v>=.88;
      if(++s.bolt===2){
        group().marked=s.torqueOK;s.bolt=0;s.torqueOK=true;
        if(++s.i===4){mode('marks',4);break}
      }
      mode('torque');status(v>=.88?'規定内の締付け。':'締付け不足。点検で締め直せます。');break;
    }
    case 'marks':
      s.result=settle(s);mode('inspect',5);break;
    case 'inspect':mode('result',5);break;
  }
}
function stop(){
  if(!work())return;
  if(s.stopped){if(s.wind>=10){status('まだ強風です。10 m/s未満になるまで待機。');return}s.stopped=false}
  else {s.stopped=true;for(const p of parts.slice(0,4))if(s.placed.has(p.id))s.guys.add(p.id)}
  status(s.stopped?'作業を中止しました。主柱に仮控えを張ります。':'風が収まりました。作業を再開。');controlState();
}
const accelerate=()=>{if(canAccelerate()){s.fast=!s.fast;controlState()}};
$('wind-stop').onclick=stop;
$('speed').onclick=accelerate;
$('camera-left').onclick=()=>angle-=.3;
$('camera-right').onclick=()=>angle+=.3;
document.addEventListener('keydown',e=>{
  if(e.altKey||e.ctrlKey||e.metaKey||e.repeat)return;
  if(e.key==='Enter'&&document.activeElement?.tagName==='BUTTON')return;
  if(s.mode==='foot'&&e.key.startsWith('Arrow')){
    const map={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    if(map[e.key]){e.preventDefault();adjust(...map[e.key])}
  }
  if(e.key==='Enter'){e.preventDefault();confirmAction()}
  if(e.key.toLowerCase()==='s')stop();
  if(e.key.toLowerCase()==='x')reject();
  if(s.mode==='order'&&/^[123]$/.test(e.key))order(Number(e.key)-1);
  if(s.mode==='order'&&e.key==='Backspace'&&s.order.length){e.preventDefault();s.order=[];render()}
  if(e.key.toLowerCase()==='f'&&canAccelerate()){e.preventDefault();accelerate()}
  if(e.key===' '&&s.mode==='marks'&&document.activeElement?.tagName!=='BUTTON'){e.preventDefault();confirmAction()}
});
function tick(dt){
  if(!active()||s.mode==='brief'||s.mode==='inspect')return;
  const advance=dt*(canAccelerate()&&s.fast?4:1);
  if(s.mode!=='cure')s.elapsed+=advance;
  if(!s.stopped)s.phase+=advance;
  const p=s.windPhase,t=s.elapsed;
  s.wind=4+.9*Math.sin(.21*t+p[0])+.5*Math.sin(.67*t+p[1])+.25*Math.sin(1.9*t+p[2]);
  for(const {at,peak,ramp,hold} of s.gusts){
    const e=t-at;
    if(e>=0&&e<=2*ramp+hold)s.wind+=smooth(Math.min(1,e/ramp,(2*ramp+hold-e)/ramp))*(peak-4);
  }
  if(s.wind<10){s.counted=false;s.deformCounted=false;s.exposure=0}
  else if(work()&&!s.stopped){
    s.exposure+=advance;
    if(!s.counted&&s.exposure>3){
      s.counted=true;s.violations++;
      status('強風の中で作業を継続：安全違反。作業を中止してください。');
    }
    if(s.exposure>3&&!s.deformCounted&&deflection(s.placed,s.guys,s.wind)>5){
      s.deformCounted=true;s.deformed++;status('主柱が強風で揺れました。仮控えを張ってください。');
    }
  }
  if(s.mode==='pour'&&s.phase>=2){s.fast=false;mode('cure')}
  if(s.mode==='cure'&&s.phase>=1.6)mode('backfill');
  if(s.mode==='backfill'&&s.phase>=1){s.fast=false;mode('order',1)}
  if(s.logistics&&!s.logistics.done)s.logistics.advance(advance);
  if(s.mode==='haul'||s.mode==='material'){
    const arrived=s.logistics.arrived.map(i=>bundles[i]);
    $('haul-status').textContent=(arrived.length?'到着：'+arrived.join('・'):'搬入中')+(s.logistics.vehicles.some(v=>v.waiting)?' ／ AGV待機あり':'');
    if(s.mode==='haul'&&arrived.length){s.fast=false;beginErection()}
    else if(s.mode==='material'&&s.logistics.arrived.includes(part().kind)){s.fast=false;launchPart()}
  }
  if(s.mode==='swing'&&!s.stopped){
    s.amp=Math.max(0,s.amp+advance*(.35+.10*s.wind-(s.phase>25?1.5:0)));
    if(s.amp>14){s.hits++;s.amp=5;status('吊り荷が接触。補修費が発生しました。')}
    if(s.amp<2.5)beginAim();
  }
  if(s.mode==='set'&&s.phase>=(part().kind===0?1.4:3.8)){s.fast=false;installPart()}
  if(s.mode==='robot_bolt'){
    const count=Math.min(24,Math.floor(s.phase/.3));
    while(s.robotBolt<count){const i=4+s.robotBolt++;s.groups[i].marked=!s.missing.has(i)}
    $('robot-bolt-progress').textContent=`${count} / 24 箇所`;
    if(count===24){s.fast=false;mode('torque')}
  }
}
function meterFrame(){
  const cursor=$('content').querySelector('.meter b'), band=$('content').querySelector('.meter i');
  if(cursor){
    if(s.mode==='torque'){cursor.style.left=torque()/1.5*100+'%';band.style.left=.88/1.5*100+'%';band.style.width=.24/1.5*100+'%'}
    else{cursor.style.left=50+swing()*45+'%';band.style.width='100%';band.style.background='linear-gradient(90deg,#88aa52 20.75%,transparent 20.75%,transparent 79.25%,#88aa52 79.25%)'}
  }
  const targetEl=$('content').querySelector('.target');
  if(targetEl){const p=s.mode==='foot'?s.foot[s.i]:aim();
    const foot=s.mode==='foot', good=foot?footingGreen(p):Math.hypot(...p)<=AIM_TOL;
    targetEl.dataset.aligned=String(good);
    if(foot)$('foot-grade').textContent=good?'優（2 mm以内）':Math.hypot(...p)<=FOUNDATION_TOL?'可（5 mm以内）':'許容外（5 mm超）';
    const scale=foot?2.5:2;
    targetEl.querySelector('b').style.transform=`translate(calc(-50% + ${p[0]*scale}px),calc(-50% + ${p[1]*scale}px))`;
  }
}
function frame(now){
  const dt=Math.min(.1,(now-prev)/1000);prev=now;tick(dt);meterFrame();view.draw(s,parts,angle,swing,aim);
  const t=Math.floor(s.elapsed);
  $('clock').textContent=`${String(Math.floor(t/60)).padStart(2,'0')}:${String(t%60).padStart(2,'0')} / 07:00`;
  $('wind').textContent=`風速 ${s.wind.toFixed(1)} m/s${s.stopped?'・作業中止':''}`;
  $('wind').classList.toggle('danger',s.wind>=10);
  $('wind-stop').classList.toggle('danger',s.wind>=10);
  $('progress').textContent=`部材 ${s.placed.size} / ${parts.length}`;
  if(noticeUntil&&now>noticeUntil){noticeUntil=0;$('notice').textContent=''}
  requestAnimationFrame(frame);
}
s=fresh();
const loading=$('content');
loading.append(paragraph('PC版と同じ3D現場を読み込んでいます…','detail'));
try{
  view=await loadSiteView($('scene'));
  render();requestAnimationFrame(frame);
}catch(e){
  console.error(e);
  loading.replaceChildren(paragraph('3D現場を起動できませんでした。WebGL 2が使えるブラウザで再読み込みしてください。','detail'));
  loading.append(button('もう一度読み込む',()=>location.reload(),true));
}
