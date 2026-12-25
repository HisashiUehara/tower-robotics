import json
import numpy as np
from towersim.site import model as m
cases=[
    dict(foot=[[0,0]]*4, elapsed=320, wrong=0, unmarked=0, violations=0, placed=16, guys=False),
    dict(foot=[[4,0]]*4, elapsed=450, wrong=0, unmarked=0, violations=1, placed=4, guys=False),
    dict(foot=[[4,0],[-4,0],[-4,0],[4,0]], elapsed=500, wrong=1, unmarked=2, violations=2, placed=4, guys=True),
]
for c in cases:
    s=m.Site(seed=1)
    for f,v in zip(s.footings,c['foot']): f.err=np.array(v,dtype=float)
    for p in s.parts[:c['placed']]: p.installed=True
    if c['wrong']:s.parts[4].wrong=True
    for b in s.bolts[c['unmarked']:]: b.state='tight'
    if c['guys']:s.guyed=set(range(4))
    s.stats.elapsed_s=c['elapsed']
    s.stats.wind_violations=c['violations']
    rows=s.inspect()
    result=m.settle_site(s.stats)
    c['expected']={'checks':[bool(ok) for _,_,ok in rows],'total':result.total_yen,'rank':result.rank,'deflection':s.stats.final_deflection_mm}
print(json.dumps(cases,separators=(',',':')))
