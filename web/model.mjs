// Browser port of the simplified first-panel mode (towersim/site/model.py).
export const corners = [[4,4],[-4,4],[-4,-4],[4,-4]];
export const bundles = ['主柱材', '水平材', '筋交い材'];
export const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const legs = corners.map(([x,y], i) => ({id: 'P'+(i+1), kind: 0, face:i, a:[.9865*x,.9865*y,.6], b:[.8875*x,.8875*y,5], width:.22}));
export const parts = [...legs, ...legs.map((p,i) => ({id:'H'+(i+1), kind:1, face:i, a:p.b, b:legs[(i+1)%4].b, width:.12})), ...legs.flatMap((p,i) => {
  const q = legs[(i+1)%4];
  return [{id:'D'+(i+1)+'-a', kind:2, face:i, a:[...corners[i],0], b:q.b,width:.09},
          {id:'D'+(i+1)+'-b', kind:2, face:i, a:[...corners[(i+1)%4],0], b:p.b,width:.09}];
})];
const len = p => Math.hypot(...p.a.map((v,i)=>v-p.b[i]));
export function foundation(foot) {
  const xy=foot.map(([x,y],i)=>[corners[i][0]+x/1000,corners[i][1]+y/1000]);
  const between=(a,b)=>Math.hypot(xy[a][0]-xy[b][0],xy[a][1]-xy[b][1]);
  const sides=xy.map((_,i)=>(between(i,(i+1)%4)-8)*1000);
  const dims=[...sides,...[0,1].map(i=>(between(i,i+2)-8*Math.SQRT2)*1000)];
  const tilt=Math.hypot(...[0,1].map(i=>foot.reduce((a,p)=>a+p[i]/4,0)));
  return {sides, worst:Math.max(...dims.map(Math.abs)), outside:dims.filter(n=>Math.abs(n)>5).length, tilt};
}
export function deflection(placed, guys, wind) {
  return Math.max(...corners.map((_,i)=>{
    const installed=parts.filter(p=>placed.has(p.id)&&(p.face===i||(p.kind===0&&p.face===(i+1)%4)));
    const uprights=installed.filter(p=>p.kind===0);
    if(!uprights.length) return 0;
    let k=uprights.reduce((a,p)=>a+3*205e9*1.5e-6/(4.4**3)+(guys.has(p.id)?8e5:0),0);
    if(uprights.length===2) for(const p of installed.filter(p=>p.kind===2)) {
      k+=205e9*.00075/len(p)*(Math.hypot(p.a[0]-p.b[0],p.a[1]-p.b[1])/len(p))**2;
    }
    return installed.reduce((a,p)=>a+1.225*wind**2*p.width*len(p)*(p.kind===0?.5:1),0)/k*1000;
  }));
}
export function settle(s) {
  const report=foundation(s.foot), badParts=s.wrong.size, unmarked=s.groups.filter(g=>!g.marked).length, d=deflection(s.placed,s.guys,15);
  const checks=[
    ['根開き・対角', report.worst.toFixed(1)+' mm / 許容 5 mm', !report.outside],
    ['建て入れ',report.tilt.toFixed(1)+' mm / 許容 3 mm',report.tilt<=3],
    ['部材照合', '取付間違い '+badParts+' 本', !badParts],
    ['締付け', 'マークなし '+unmarked+' 箇所', !unmarked],
    ['骨組の剛性', d.toFixed(2)+' mm / 許容 5 mm', d<=5],
    ['安全', '強風時の違反 '+s.violations+' 回', !s.violations]
  ];
  const base=1800000, over=s.elapsed-420, money=[['請負額',base]];
  money.push(over>0 ? ['工期超過',-Math.round(base*Math.min(.5,.004*over))]:['早期完工',Math.round(base*Math.min(.15,-.0015*over))]);
  for(const [n,label,rate] of [[report.outside,'基礎の是正',.05],[+(report.tilt>3),'建て入れ不良',.08],
    [badParts,'取付間違い',.06],[unmarked,'締め忘れ',.05],[s.replaced,'ボルト交換',.01],[s.rework,'孔合わせの手戻り',.01],
    [s.hits,'吊り荷の接触',.04],[s.deformed,'主柱の変形',.08],[s.violations,'安全違反',.15]]) {
    if(n) money.push([label+' × '+n,-Math.round(base*rate*n)]);
  }
  const total=money.reduce((a,[,value])=>a+value,0);
  const rank=[['S',1.10],['A',.95],['B',.8],['C',.5],['D',-Infinity]].find(([,min])=>total/base>=min)[0];
  return {checks,money,total,rank};
}

const route=[[-15,9],[-9.5,9],[-4,9],[-1,8.2],[1.5,8]];
const distances=[0];
for(let i=1;i<route.length;i++)distances.push(distances[i-1]+Math.hypot(route[i][0]-route[i-1][0],route[i][1]-route[i-1][1]));
const distance=distances.at(-1), gap=7, speed=2.2;
const narrow=s=>s>=4.5&&s<=10.2;
const outbound=v=>['load','out','unload'].includes(v.state);
export class Logistics {
  constructor(order){
    this.queue=[...order];this.arrived=[];
    this.vehicles=[0,-gap].map(s=>({s,state:'idle',timer:0,bundle:null,waiting:false}));
  }
  get done(){return this.arrived.length===3}
  advance(dt){
    for(const v of this.vehicles){
      const o=this.vehicles.find(o=>o!==v);
      v.waiting=false;
      if(v.state==='idle'){
        if(v.s<0){
          if(o.state==='load')v.waiting=true;else v.s=Math.min(0,v.s+speed*dt);
        }else if(this.queue.length&&o.state!=='load'){
          v.state='load';v.bundle=this.queue.shift();v.timer=3;
        }
      }else if(v.state==='load'||v.state==='unload'){
        v.timer-=dt;
        if(v.timer<=0){
          if(v.state==='load')v.state='out';
          else{this.arrived.push(v.bundle);v.bundle=null;v.state='back'}
        }
      }else{
        const dir=v.state==='out'?1:-1, next=v.s+dir*speed*dt;
        const following=outbound(o)===outbound(v)&&o.state!=='idle'&&(o.s-v.s)*dir>0&&(o.s-v.s)*dir<gap;
        const bridge=!narrow(v.s)&&narrow(next)&&narrow(o.s)&&['out','back'].includes(o.state)&&outbound(o)!==outbound(v);
        const bay=dir===-1&&next<gap&&o.s<=1&&['idle','load'].includes(o.state);
        if(following||bridge||bay){v.waiting=true;continue}
        v.s=clamp(next,0,distance);
        if(dir===1&&v.s===distance){v.state='unload';v.timer=3}
        else if(dir===-1&&v.s===0)v.state='idle';
      }
    }
  }
  pose(v){
    if(v.s<0)return [route[0][0], route[0][1]+3.5*v.s/gap];
    const i=Math.min(route.length-2,distances.findLastIndex(d=>d<=v.s));
    const a=route[i],b=route[i+1],len=distances[i+1]-distances[i],t=(v.s-distances[i])/len;
    const lane=narrow(v.s)?0:(outbound(v)?-.5:.5);
    return [a[0]+t*(b[0]-a[0])-lane*(b[1]-a[1])/len,a[1]+t*(b[1]-a[1])+lane*(b[0]-a[0])/len];
  }
}
