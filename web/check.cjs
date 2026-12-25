const assert=require('node:assert/strict');
const origin=process.env.TOWER_URL||'http://127.0.0.1:4173';
const {chromium}=require(process.env.TOWER_PLAYWRIGHT||'playwright-core');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.TOWER_CHROMIUM||undefined,headless:true,args:process.env.TOWER_SOFTWARE_GL?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:[]});
 try{
 for(const touch of [false,true]){
  const page=await browser.newPage({viewport:touch?{width:390,height:844}:{width:1440,height:1000},hasTouch:touch,isMobile:touch});
  page.setDefaultTimeout(12000);const errors=[];const external=[];page.on('request',r=>{if(!r.url().startsWith(origin)&&!r.url().startsWith('data:'))external.push(r.url())});page.on('pageerror',e=>errors.push(String(e)));page.on('console',e=>{if(e.type()==='error')errors.push(e.text())});
  await page.addInitScript(()=>{
   const rand = (()=>{let x=1234567;return ()=>((x=(Math.imul(x,1664525)+1013904223)|0)>>>0)/4294967296})();
   Math.random=rand;
   const pending=new Map();let id=0,t=0;
   window.requestAnimationFrame=cb=>{pending.set(++id,cb);return id;};
   window.cancelAnimationFrame=i=>pending.delete(i);
   window.pulse=n=>{t=Math.max(t,performance.now());for(let i=0;i<n;i++){t+=100;const c=[...pending.values()];pending.clear();for(const cb of c)cb(t)}};
  });
  await page.goto(origin);await page.getByRole('button',{name:'工事を始める'}).waitFor({timeout:25000});
  const pulse=n=>page.evaluate(n=>window.pulse(n),n);
  const click=async name=>{const loc=page.getByRole('button',{name,exact:true});return touch?loc.tap():loc.click()};
  const snap=async name=>{if(process.env.TOWER_SCREENSHOTS)await page.screenshot({path:`${process.env.TOWER_SCREENSHOTS}/${name}.png`})};
  const heading=()=>page.locator('#title').innerText();
  await pulse(12);
  const nonblank=await page.locator('canvas').evaluate(c=>{const gl=c.getContext('webgl2');return !!gl&&!gl.isContextLost()&&c.width>200});
  assert(nonblank,'WebGL canvas initialized');
  await snap(touch?'tower-3d-mobile':'tower-3d-desktop');
  await click('工事を始める');await click('基礎の据付へ');await pulse(12);
  if(!touch)await snap('tower-3d-foundation');
  for(let i=0;i<4;i++){
   const offsets=async()=>await page.locator('.pairs strong').allTextContents().then(vals=>vals.map(parseFloat));
   let [x,y]=await offsets();
   const adjust=async(btn,key,n)=>{
    for(let j=0;j<n;j++)touch?await click(btn):await page.keyboard.press(key);
   };
   await adjust(x>4?'←':'→',x>4?'ArrowLeft':'ArrowRight',Math.abs(x-4));
   await adjust(y>0?'↑':'↓',y>0?'ArrowUp':'ArrowDown',Math.abs(y));
   assert.equal(await page.locator('.target').getAttribute('data-aligned'),'false');
   assert.match(await page.locator('#foot-grade').innerText(),/可/);
   await adjust('←','ArrowLeft',4);
   assert.match(await page.locator('#foot-grade').innerText(),/優/);
   assert.equal(await page.locator('.target').getAttribute('data-aligned'),'true');
   await click('据え付ける');
  }
  assert.equal(await heading(),'基礎寸法の検査');
  assert.equal(await page.getByRole('table',{name:'基礎寸法'}).getByRole('row').count(),7);
  await click('コンクリートを打設する');await pulse(60);
  assert.equal(await heading(),'資材の搬入順');
  for(const v of ['主柱材','水平材','筋交い材'])await click(v);
  let stopped=false,restarted=false,rejected=0,lastHeading='';
  for(let k=0;k<1600;k++){
   const h=await heading();
   if(h!==lastHeading){lastHeading=h;if(process.env.TOWER_VERBOSE)console.log(h);if(h==='取付け中：H1')await snap(touch?'tower-3d-mobile-assembly':'tower-3d-assembly')}
   if(h==='合いマークを点検')break;
   if(k===1599)throw new Error('main did not finish: '+h);
   const wind=await page.locator('#wind').textContent(), velocity=Number(wind.match(/[\d.]+/)[0]);
   const stop=page.locator('#wind-stop');
   if(velocity>=10&&await stop.isVisible()&&!wind.includes('作業中止') ){await stop.click();stopped=true;await pulse(1);continue;}
   if(wind.includes('作業中止')){
    if(velocity<10){await stop.click();restarted=true;}else {await pulse(20);continue;}
   }
   if(h.startsWith('介錯')){
    const px=await page.locator('.meter b').evaluate(b=>parseFloat(b.style.left));
    if(Math.abs(px-50)>=31)await click('ロープを引く');
   }else if(h.startsWith('建て込み')){
    if(await page.locator('.target').getAttribute('data-aligned')==='true')await click('主柱を下ろす');
   }else if(h==='吊り荷の番号を照合'){
    const [want,have]=await page.locator('.pairs strong').allTextContents();
    if(want!==have){await click('差し戻す');rejected++}else await click('吊り上げを許可');
   }else if(h.startsWith('本締め：')){
    const px=await page.locator('.meter b').evaluate(b=>parseFloat(b.style.left));
    if(px>=63&&px<=74)await click('トルクを止める');
   }
   const timed=/搬入中|到着待ち|取付け中|ロボットが本締め/.test(h);
   if(timed&&await page.locator('#speed').getAttribute('aria-pressed')==='false')await page.locator('#speed').click();
   await pulse(timed?10:1);
  }
  assert(stopped&&restarted,'strong-wind stop and resume');assert(rejected>0,'wrong load rejected');
  let missing=page.locator('.bolt-list .missing');assert(await missing.count()>0);
  while(await missing.count())touch?await missing.first().tap():await missing.first().click();
  await click('点検を終えて完了検査へ');await pulse(12);assert.equal(await heading(),'完了検査');
  await click('精算へ');
  assert.equal(await page.getByRole('table',{name:'検査結果'}).getByText('合格',{exact:true}).count(),6);
  await snap(touch?'tower-3d-mobile-result':'tower-3d-desktop-result');
  await click('もう一度遊ぶ');
  assert.match(await heading(),/今日の現場/);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
  console.log(touch?'Mobile touch full run passed':'Desktop keyboard and pointer full run passed');
  await page.close();
 }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
