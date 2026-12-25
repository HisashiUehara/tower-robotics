import test from 'node:test';
import assert from 'node:assert/strict';
import {corners,parts,foundation,Logistics,deflection,settle} from './model.mjs';

test('first panel has four legs, four horizontals and eight braces',()=>{
  assert.deepEqual([0,1,2].map(kind=>parts.filter(p=>p.kind===kind).length),[4,4,8]);
  assert.equal(new Set(parts.map(p=>p.id)).size,16);
});
test('foundation checks grip width, diagonals and tilt',()=>{
  assert.deepEqual(foundation(corners.map(()=>[0,0])),{sides:[0,0,0,0],worst:0,outside:0,tilt:0});
  const wrong=foundation([[20,0],[0,0],[0,0],[0,0]]);
  assert(wrong.outside>0);
  assert.equal(wrong.tilt,5);
});
test('AGVs deliver every order, waiting without passing on the narrow bridge',()=>{
  for(const order of [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]]){
    const l=new Logistics(order);let waited=false;
    for(let i=0;i<1500&&!l.done;i++){
      l.advance(.05);
      waited||=l.vehicles.some(v=>v.waiting);
      const inside=l.vehicles.filter(v=>v.s>=4.5&&v.s<=10.2);
      if(inside.length===2)assert.equal(inside[0].state,inside[1].state);
    }
    assert.deepEqual(l.arrived,order);
    assert.equal(waited,true);
  }
});
test('guying reduces a free leg deflection and completed braces remain stiff',()=>{
  const leg=new Set(['P1']);
  assert(deflection(leg,new Set(['P1']),13)<deflection(leg,new Set(),13));
  assert(deflection(new Set(parts.map(p=>p.id)),new Set(),15)<5);
});
test('inspection, deductions, and rank use the actual construction state',()=>{
  const s={foot:corners.map(()=>[0,0]),wrong:new Set(),placed:new Set(parts.map(p=>p.id)),guys:new Set(),
    groups:[{marked:true}],violations:0,replaced:0,rework:0,hits:0,deformed:0,elapsed:320};
  const ok=settle(s);
  assert.equal(ok.rank,'S');assert(ok.checks.every(([, ,pass])=>pass));
  s.wrong.add('D1-a');s.groups[0].marked=false;s.violations=1;
  const bad=settle(s);
  assert.equal(ok.total-bad.total,468000);
  assert.equal(bad.checks.filter(([, ,pass])=>!pass).length,3);
});
