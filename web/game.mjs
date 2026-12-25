import {corners, parts, bundles, clamp, foundation, deflection, settle, Logistics} from './model.mjs';
const $=id=>document.getElementById(id);
const money=new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY'});
const stages=['基礎','搬入','組立','本締め','点検','精算'];
let s, angle=.68, prev=performance.now(), noticeUntil=0;
const fresh=()=>({mode:'title', stage:0, elapsed:0, phase:0, i:0, part:0, wind:4, stopped:false, fast:false,
  foot:corners.map(()=>[0,0].map(()=>Math.round((7+Math.random()*8)*(Math.random()<.5?-1:1)))),
  placed:new Set(),wrong:new Set(),guys:new Set(),order:[],groups:[],violations:0,deformed:0,rework:0,hits:0,replaced:0,
  issue:4+Math.floor(Math.random()*12),exposure:0,counted:false, gustAt:Infinity});
const part=()=>parts[s.part];
const group=()=>s.groups[s.i];
const status=(msg)=>{$('notice').textContent=msg;noticeUntil=performance.now()+3800};
const mode=(m,stage=s.stage)=>{Object.assign(s,{mode:m,stage,phase:0});render()};
const button=(text,action,primary=false)=>{const b=document.createElement('button');b.textContent=text;
  if(primary)b.classList.add('primary');b.onclick=action;return b};
const paragraph=(text,cls)=>{const p=document.createElement('p');p.className=cls;p.textContent=text;return p};
const checkModes=['swing','aim','check','torque'];
const active=()=>!['title','result'].includes(s.mode);
const work=()=>checkModes.includes(s.mode);
function render(){
  const box=$('content');box.replaceChildren();
  $('stages').replaceChildren(...stages.map((name,i)=>{const el=document.createElement('span');el.className='step';el.textContent=`${i+1} ${name}`;
    if(i===s.stage&&active())el.setAttribute('aria-current','step');return el}));
  $('tools').hidden=!active();
  $('wind-stop').hidden=s.stage<2||s.stage>3;
  $('speed').hidden=s.mode!=='haul';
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
    act('工事を始める',()=>mode('foot'),true);
  }else if(s.mode==='foot'){
    show(`基礎材の据付 ${s.i+1}/4`,'矢印で1 mmずつ調整。中央の十字に近づけてから据え付けます。オレンジの点が現在位置です。');
    box.append(target());pair('左右のずれ',s.foot[s.i][0]+' mm','前後のずれ',s.foot[s.i][1]+' mm');
    for(const [label,x,y] of [['←',-1,0],['→',1,0],['↑',0,-1],['↓',0,1]])act(label,()=>adjust(x,y));
    act('据え付ける',confirmAction,true);
  }else if(s.mode==='order'){
    show('資材の搬入順','3種類の搬入順を指定してください。主柱材から搬入すると、後の工事を始めやすくなります。');
    for(const [i,label] of bundles.entries()) { const b=act(label,()=>order(i),s.order.length===i);b.disabled=s.order.includes(i); }
    box.append(paragraph(s.order.map(i=>bundles[i]).join(' → ')||'順番を選んでください。','detail'));
  }else if(s.mode==='haul'){
    show('AGVが資材を搬入中','2台が資材を運びます。橋では一車線になるため、すれ違う車は待機します。');
    const p=paragraph('','detail');p.id='haul-status';box.append(p);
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
    grid.replaceChildren(...s.groups.map(g=>{
      const b=button(`${g.id} ${g.marked?'●':'○'}`,()=>{
        if(g.marked)return;
        g.marked=true;s.elapsed+=2;render();status(g.id+' を締め直しました');
      });
      b.setAttribute('aria-label',g.id+(g.marked?' マーク済み':' マークなし・締め直す'));
      if(!g.marked)b.className='missing';return b;
    }));
    box.append(grid);act('点検を終えて精算する',confirmAction,true);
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
function target(){const el=document.createElement('div');el.className='target';el.setAttribute('aria-hidden','true');el.append(document.createElement('i'),document.createElement('b'));return el}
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
  values[0].textContent=f[0]+' mm';values[1].textContent=f[1]+' mm';
}
function order(i){
  if(s.mode!=='order'||s.order.includes(i))return;
  s.order.push(i);
  if(s.order.length===3){s.logistics=new Logistics(s.order);mode('haul');return}render();
}
function nextPart(){
  s.placed.add(part().id);
  if(part().kind!==0&&Math.abs(foundation(s.foot).sides[part().face])>4)s.rework++;
  s.part++;
  if(s.part<parts.length){if(part().kind===0)beginLeg();else mode('check');return}
  const missed=4+Math.floor(Math.random()*24);
  s.groups=parts.flatMap(p=>p.kind===0?[{id:p.id,marked:false}]:[{id:p.id+'①',marked:true},{id:p.id+'②',marked:true}]);
  s.groups[missed].marked=false;
  Object.assign(s,{i:0,bolt:0,torqueOK:true});
  mode('torque',3);
}
function beginLeg(){s.amp=7;s.tries=0;mode('swing',2)}
function hooked(){
  const p=part();
  if(s.part!==s.issue)return p.id;
  return p.kind===1?'H'+((p.face+1)%4+1):p.id.slice(0,-1)+(p.id.endsWith('a')?'b':'a');
}
function start(){s=fresh();$('notice').textContent='';render()}
function reject(){
  if(s.mode!=='check'||s.stopped)return;
  s.elapsed+=1.5;
  status(part().id===hooked()?'図面どおりでした。照合の分だけ時間を使いました。':'差し戻し成功。正しい部材に掛け替えました。');
  nextPart();
}
const swing=()=>Math.sin(s.phase*2*Math.PI/2.2);
const aim=()=>{const a=(15+.45*s.wind)*.76**s.tries;return [a*Math.sin(1.65*s.phase),.48*a*Math.sin(3.3*s.phase)]};
const torque=()=>1.5*((s.phase%2.1)/2.1);
function confirmAction(){
  if(s.stopped)return;
  switch(s.mode){
    case 'title':mode('foot');break;
    case 'foot':
      s.i++;
      if(s.i===4)mode('order',1); else render();
      break;
    case 'swing':
      if(Math.abs(swing())>=.64){s.amp*=.45;status('介錯成功。振れが小さくなりました。');if(s.amp<1.6)mode('aim')}
      else{s.amp*=1.25;status('振れの端で引いてください。')}
      break;
    case 'aim':
      if(Math.hypot(...aim())<=5.5){nextPart();status('建て込み成功。')}
      else{s.tries++;s.rework++;status('孔が合いませんでした。緑の円を狙って再挑戦。')}
      break;
    case 'check':
      if(hooked()!==part().id){s.wrong.add(part().id);status('番号の違う部材を取り付けました。')}
      nextPart();break;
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
      s.result=settle(s);mode('result',5);break;
  }
}
function stop(){
  if(!work())return;
  if(s.stopped){if(s.wind>=10){status('まだ強風です。10 m/s未満になるまで待機。');return}s.stopped=false}
  else {s.stopped=true;for(const p of parts.slice(0,4))if(s.placed.has(p.id))s.guys.add(p.id)}
  status(s.stopped?'作業を中止しました。主柱に仮控えを張ります。':'風が収まりました。作業を再開。');controlState();
}
const accelerate=()=>{if(s.mode==='haul'){s.fast=!s.fast;controlState()}};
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
  if(s.mode==='order'&&'123'.includes(e.key))order(Number(e.key)-1);
  if(e.key===' '&&s.mode==='marks'&&document.activeElement?.tagName!=='BUTTON'){e.preventDefault();confirmAction()}
});
function tick(dt){
  if(!active())return;
  const advance=dt*(s.mode==='haul'&&s.fast?4:1);
  s.elapsed+=advance;
  if(!s.stopped)s.phase+=advance;
  const t=s.elapsed-s.gustAt;
  const g=t<0||t>21?0:Math.min(1,t/4,(21-t)/5);
  s.wind=4+.65*Math.sin(s.elapsed*.21)+.3*Math.sin(s.elapsed*.73)+9*g;
  if(s.wind<10){s.counted=false;s.exposure=0}
  else if(work()&&!s.stopped){
    s.exposure+=advance;
    if(!s.counted&&s.exposure>=3){
      s.counted=true;s.violations++;
      if(deflection(s.placed,s.guys,s.wind)>5)s.deformed++;
      status('強風の中で作業を継続：安全違反。作業を中止してください。');
    }
  }
  if(s.mode==='swing'&&!s.stopped){
    s.amp+=advance*(s.phase>22?-1.45:.28);
    if(s.amp>=14){s.hits++;s.amp=7;status('吊り荷が接触。補修費が発生しました。')}
    if(s.amp<1.6)mode('aim');
  }
  if(s.mode==='haul'){
    s.logistics.advance(advance);
    const arrived=s.logistics.arrived.map(i=>bundles[i]);
    $('haul-status').textContent=(arrived.length?'到着：'+arrived.join('・'):'搬入中')+(s.logistics.vehicles.some(v=>v.waiting)?' ／ AGV待機あり':'');
    if(s.logistics.done){s.fast=false;s.gustAt=s.elapsed+19;beginLeg()}
  }
}
function meterFrame(){
  const cursor=$('content').querySelector('.meter b'), band=$('content').querySelector('.meter i');
  if(cursor){
    if(s.mode==='torque'){cursor.style.left=torque()/1.5*100+'%';band.style.left=.88/1.5*100+'%';band.style.width=.24/1.5*100+'%'}
    else{cursor.style.left=50+swing()*45+'%';band.style.width='100%';band.style.background='linear-gradient(90deg,#88aa52 21%,transparent 21%,transparent 79%,#88aa52 79%)'}
  }
  const targetEl=$('content').querySelector('.target');
  if(targetEl){const p=s.mode==='foot'?s.foot[s.i]:aim();
    targetEl.dataset.aligned=String(Math.hypot(...p)<=(s.mode==='aim'?5.5:5));
    targetEl.querySelector('b').style.transform=`translate(calc(-50% + ${p[0]*2}px),calc(-50% + ${p[1]*2}px))`;
  }
}
const canvas=$('scene'), ctx=canvas.getContext('2d');
function scene(){
  const scale=28;
  const project=([x,y,z])=>[470+scale*(x*Math.cos(angle)-y*Math.sin(angle)),386+scale*.46*(x*Math.sin(angle)+y*Math.cos(angle))-scale*z];
  function shape(points,fill){ctx.beginPath();points.map(project).forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.closePath();ctx.fillStyle=fill;ctx.fill()}
  function line(p,q,c,w=1,dash=[]){const a=project(p),b=project(q);ctx.beginPath();ctx.moveTo(...a);ctx.lineTo(...b);ctx.lineWidth=w;ctx.strokeStyle=c;ctx.setLineDash(dash);ctx.stroke();ctx.setLineDash([])}
  function label(p,v,color='#f5f1dc'){const [x,y]=project(p);ctx.font='bold 15px ui-monospace, monospace';ctx.fillStyle=color;ctx.fillText(v,x,y)}
  const sky=ctx.createLinearGradient(0,0,0,620);sky.addColorStop(0,'#263d47');sky.addColorStop(.62,'#4d6c65');sky.addColorStop(1,'#172b2c');ctx.fillStyle=sky;ctx.fillRect(0,0,900,620);
  for(let i=0;i<3;i++){ctx.beginPath();ctx.moveTo(0,300+i*25);for(let x=0;x<=900;x+=50)ctx.lineTo(x,210+Math.sin(.012*x+i)*43+i*38);ctx.lineTo(900,450);ctx.lineTo(0,450);ctx.fillStyle=['#41585a','#3c5550','#334e47'][i];ctx.fill()}
  shape([[-18,-13,0],[15,-13,0],[15,13,0],[-18,13,0]],'#34534a');
  for(let x=-16;x<=14;x+=2)line([x,-12,0],[x,12,0],'#44665b');
  for(let y=-12;y<=12;y+=2) line([-16,y,0],[14,y,0],'#44665b');
  line([-16,9,.1],[2,8,.1],'#9b8557',16);
  line([-16,9,.12],[2,8,.12],'#dfc596',2,[9,9]);
  if(s.mode==='haul'){
    for(let i=0;i<2;i++){
      const [x,y]=s.logistics.pose(s.logistics.vehicles[i]);
      shape([[x-.7,y-.4,.3],[x+.7,y-.4,.3],[x+.7,y+.4,.3],[x-.7,y+.4,.3]],i?'#d9ec79':'#ffd183');
      label([x,y,1], 'AGV-'+(i+1));
    }
  }
  corners.forEach(([x,y],i)=>{
    const on= s.mode!=='title'&&(s.stage>0||s.mode==='foot'&&i<=s.i);
    shape([[x-.65,y-.65,.09],[x+.65,y-.65,.09],[x+.65,y+.65,.09],[x-.65,y+.65,.09]],on?'#d2c59e':'#61786b');
    line([x,y,0],[x,y,.65],on?'#ede0ac':'#8ca49a',4);
    label([x+.32,y,.5],`F${i+1}`);
  });
  // Design ghost provides a reference even before the first piece arrives.
  for(const p of parts){const built=s.placed.has(p.id);
    if(!built&&s.mode!=='title'){line(p.a,p.b,'#c2d8b67a',1.3,[5,6]);continue}
    line(p.a,p.b,s.wrong.has(p.id)?'#ffad83':'#d7e2cf',p.kind===0?6:3);
    if(s.guys.has(p.id))line(p.b,[p.a[0]*1.6,p.a[1]*1.6,0],'#f8cb68',1.5);
  }
  const crane=[9,-3,0], apex=[9,-3,8], jib=[1,0,9];
  line(crane,apex,'#e7ac55',7);line(apex,jib,'#f9ce73',5);line([9,-3,5],jib,'#c28d4c',2);
  const hook=[1+swing()*(s.mode==='swing'?1:0),0,6.4];line(jib,hook,'#f5e8c7',1.5);
  if(s.mode==='swing'||s.mode==='aim')line(hook,[hook[0]+swing()*.8,0,2.1], '#ffd589',5);
  label([-14,10,.1],'STOCK');label([4,8,.1],'SITE 01');
}
function frame(now){
  const dt=Math.min(.1,(now-prev)/1000);prev=now;tick(dt);meterFrame();scene();
  const t=Math.floor(s.elapsed);
  $('clock').textContent=`${String(Math.floor(t/60)).padStart(2,'0')}:${String(t%60).padStart(2,'0')}`;
  $('wind').textContent=`風速 ${s.wind.toFixed(1)} m/s${s.stopped?'・作業中止':''}`;
  $('wind').classList.toggle('danger',s.wind>=10);
  $('wind-stop').classList.toggle('danger',s.wind>=10);
  $('progress').textContent=`部材 ${s.placed.size} / ${parts.length}`;
  if(noticeUntil&&now>noticeUntil){noticeUntil=0;$('notice').textContent=''}
  requestAnimationFrame(frame);
}
s=fresh();render();requestAnimationFrame(frame);
