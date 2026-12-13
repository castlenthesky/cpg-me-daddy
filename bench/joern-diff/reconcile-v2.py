#!/usr/bin/env python3
# Usage: python3 -I reconcile-v2.py [run-dir]   (after CMP_SUFFIX=.v2 compare.mjs in every project of the run)
# For every graded sample, find the same site in the v2 comparator output and report bucket moves.
import json,glob,os,collections,sys
R=os.path.expanduser(sys.argv[1] if len(sys.argv)>1 else '~/projects/foss/_cpg-vs-joern/runs/2026-12-13')
def key(r): return (r['bucket'].split(':')[0] if ':' in r['bucket'] else 'call', r['file'], r['line'], r.get('name'))
tot=collections.Counter(); moves=[]
for p in sorted(os.listdir(R)):
  d=f'{R}/{p}'
  if p.startswith('_') or ' ' in p or not os.path.exists(f'{d}/cmp-calls.v2.jsonl'): continue
  v2={}; pop1=collections.Counter(); pop2=collections.Counter()
  for f,pop,store in [('cmp-calls.jsonl',pop1,None),('cmp-methods.jsonl',pop1,None),('cmp-calls.v2.jsonl',pop2,v2),('cmp-methods.v2.jsonl',pop2,v2)]:
    for l in open(f'{d}/{f}'):
      r=json.loads(l); pop[r['bucket']]+=1
      if store is not None:
        k=(r['file'],r['line'],r.get('name'))
        store.setdefault(k,[]).append(r['bucket'])
  for sf in glob.glob(f'{d}/samples/*.jsonl'):
    for l in open(sf):
      s=json.loads(l); k=(s['file'],s['line'],s.get('name'))
      got=v2.get(k,[])
      if s['bucket'] in got: tot['same']+=1
      else:
        tot['moved']+=1; moves.append((p,s['id'],s['bucket'],got or ['(gone)']))
  ch={b:(pop1[b],pop2[b]) for b in sorted(set(pop1)|set(pop2)) if pop1[b]!=pop2[b]}
  if ch: print(p,'population changes:',ch)
print(dict(tot))
for m in moves: print(*m)
