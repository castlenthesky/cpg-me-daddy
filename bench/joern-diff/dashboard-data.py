#!/usr/bin/env python3
"""Turn one dated run's _report/ into the CSV files the benchmark dashboard reads.

Usage: python3 -I dashboard-data.py <runs-root>/<date> <out-dir> [gaps.csv]

Every file has a `run` column (the date), so a new run's rows are appended to the same files
(pass the previous out-dir's files in place: rows for this run are replaced, others kept).
Writes: runs.csv (one row per run, the trend tab), projects.csv, buckets.csv, audit.csv,
gaps.csv (copied from the hand-kept gaps file, tagged with the run).

Link categories per project, projected from graded samples onto bucket populations:
  parity        both tools link the same target (`agree`)
  differ        both link, different targets (`agree-not-first` + `disagree`)
  cpg_only      only cpg links; split true / false by cpg's graded verdicts
  joern_only    only Joern links; split true / partial / false by Joern's graded verdicts
Memory: `cpg_rss_mb` and `joern_rss_mb` (projects.csv), `cpg_peak_rss_mb` and `joern_peak_rss_mb` (runs.csv)
are the figures the page shows. What each one counts is said beside it, in `*_memory_counts`:
  all processes     the most all the tool's processes held at once (tree-mem.py; every run since it). THE RULE:
                    it is the larger of the sampled sum and the largest process. The sum counts a page that
                    several of the tool's processes share once, is sampled every 0.2 s and can miss a short
                    peak; the largest process is the kernel's own figure and misses none. Both are lower
                    bounds of the true peak, so the larger one is the better.
  largest process   GNU time's figure, all that an older run measured; also for Joern files reused from one
  mixed             (runs.csv) some projects have the one, some the other
Two figures compare only when they count the same. projects.csv keeps both parts: `*_all_processes_mb`, the
sampled sum (empty where it was not measured), and `*_largest_process_mb`, in every row.
A bucket with a population but no graded samples is left out of the true/false split and
counted in `*_unknown`.
"""
import csv, json, os, sys

run_dir, out_dir = sys.argv[1], sys.argv[2]
gaps_in = sys.argv[3] if len(sys.argv) > 3 else os.path.join(os.path.dirname(__file__), 'dashboard-gaps.csv')
run = os.path.basename(os.path.normpath(run_dir))
rep = os.path.join(run_dir, '_report')
os.makedirs(out_dir, exist_ok=True)

def rd(name):
    with open(os.path.join(rep, name), newline='') as f:
        return list(csv.DictReader(f))

def num(x, d=0.0):
    try:
        return float(x)
    except (TypeError, ValueError):
        return d

projects = rd('projects.csv')
buckets = rd('buckets.csv')
estimates = {(r['project'], r['tool']): r for r in rd('estimates.csv')}
graded = rd('graded.csv')
audit = json.load(open(os.path.join(rep, 'audit.json')))

def shares(b, tool, keys):
    """Verdict shares among the graded verdicts in `keys` for one bucket row."""
    counts = {k: num(b.get(f'{tool}:{k}')) for k in keys}
    n = sum(counts.values())
    return {k: (v / n if n else None) for k, v in counts.items()}

ALL, ONE = 'all processes', 'largest process'

def memory(p, tool, column):
    """One tool's memory columns of a project row, by the rule above."""
    tree, one = p.get(f'{column}PeakTreeMB'), num(p[f'{column}MaxRssMB'])
    return {f'{tool}_rss_mb': max(num(tree), one) if tree else one, f'{tool}_memory_counts': ALL if tree else ONE,
            f'{tool}_all_processes_mb': num(tree) if tree else None, f'{tool}_largest_process_mb': one}

LANG = {'pythonsrc': 'Python', 'jssrc': 'JS/TS'}
proj_rows = []
for p in projects:
    name = p['project']
    pb = {b['bucket']: b for b in buckets if b['project'] == name}
    pop = lambda k: num(pb[k]['population']) if k in pb else num(p.get(f'bucket:{k}'))
    row = {
        'run': run, 'project': name, 'language': LANG.get(p['language'], p['language']),
        'commit': p['commit'], 'files': int(num(p['filesBoth'])),
        'cpg_wall_s': num(p['cpgWallS']), 'cpg_cpu_s': num(p['cpgCpuS']),
        **memory(p, 'cpg', 'cpg'),
        'joern_wall_s': num(p['joernParseWallS']), 'joern_cpu_s': num(p['joernParseCpuS']),
        **memory(p, 'joern', 'joernParse'), 'joern_export_wall_s': num(p['joernExportWallS']),
        'cpg_functions': int(num(p['methodsCpg'])), 'joern_functions': int(num(p['methodsJoern'])),
        'matched_functions': int(num(p['methodsMatched'])),
        'cpg_types': int(num(p['typesCpg'])), 'joern_types': int(num(p['typesJoern'])),
        'cpg_call_sites': int(num(p['callsCpg'])), 'joern_call_sites': int(num(p['callsJoern'])),
        'matched_call_sites': int(num(p['callsMatched'])),
        'sites_cpg_only': int(num(p['sitesCpgOnly'])), 'sites_joern_only': int(num(p['sitesJoernOnly'])),
    }
    parity = pop('agree')
    differ = pop('agree-not-first') + pop('disagree')
    row['parity'] = round(parity)
    row['differ'] = round(differ)
    # differ: cpg and Joern verdicts pooled over the two buckets
    dc = {'correct': 0, 'wrong': 0, 'partial': 0}
    dj = {'correct': 0, 'wrong': 0, 'partial': 0}
    unknown = 0
    for k in ('agree-not-first', 'disagree'):
        b = pb.get(k)
        if not b or num(b['graded']) == 0:
            unknown += pop(k)
            continue
        sc = shares(b, 'cpg', ['correct', 'partial', 'wrong'])
        sj = shares(b, 'joern', ['correct', 'partial', 'wrong'])
        for v in dc:
            dc[v] += pop(k) * (sc[v] or 0)
            dj[v] += pop(k) * (sj[v] or 0)
    row['differ_cpg_true'] = round(dc['correct'])
    row['differ_cpg_false'] = round(dc['wrong'] + dc['partial'])
    row['differ_joern_true'] = round(dj['correct'])
    row['differ_joern_partial'] = round(dj['partial'])
    row['differ_joern_false'] = round(dj['wrong'])
    co, jo = pop('cpg-only'), pop('joern-only')
    row['cpg_only'] = round(co)
    b = pb.get('cpg-only')
    if b and num(b['graded']) > 0:
        s = shares(b, 'cpg', ['correct', 'partial', 'wrong'])
        row['cpg_only_true'] = round(co * (s['correct'] or 0))
        row['cpg_only_false'] = round(co * ((s['wrong'] or 0) + (s['partial'] or 0)))
    else:
        row['cpg_only_true'] = row['cpg_only_false'] = ''
        unknown += co
    row['joern_only'] = round(jo)
    b = pb.get('joern-only')
    if b and num(b['graded']) > 0:
        s = shares(b, 'joern', ['correct', 'partial', 'wrong'])
        row['joern_only_true'] = round(jo * (s['correct'] or 0))
        row['joern_only_partial'] = round(jo * (s['partial'] or 0))
        row['joern_only_false'] = round(jo * (s['wrong'] or 0))
    else:
        row['joern_only_true'] = row['joern_only_partial'] = row['joern_only_false'] = ''
        unknown += jo
    row['links_unknown'] = round(unknown)
    for t in ('cpg', 'joern'):
        e = estimates.get((name, t), {})
        row[f'{t}_links'] = int(num(e.get('workspaceLinks')))
        row[f'{t}_true_links'] = int(num(e.get('estCorrect')))
        row[f'{t}_true_lo'] = int(num(e.get('estCorrectLo')))
        row[f'{t}_true_hi'] = int(num(e.get('estCorrectHi')))
        row[f'{t}_precision'] = e.get('estPrecision', '')
    g = [r for r in graded if r['project'] == name]
    row['graded'] = len(g)
    for w in ('cpg', 'joern', 'both', 'neither'):
        row[f'wins_{w}'] = sum(1 for r in g if r['winner'] == w)
    proj_rows.append(row)

bucket_rows = []
for b in buckets:
    if num(b['graded']) == 0:
        continue
    r = {'run': run, 'project': b['project'], 'bucket': b['bucket'],
         'population': int(num(b['population'])), 'graded': int(num(b['graded']))}
    for t in ('cpg', 'joern'):
        for v in ('correct', 'partial', 'wrong', 'missed', 'abstained'):
            r[f'{t}_{v}'] = int(num(b[f'{t}:{v}']))
        r[f'{t}_right_rate'] = b[f'{t}:rightRate']
    for w in ('cpg', 'joern', 'both', 'neither'):
        r[f'wins_{w}'] = int(num(b[f'winner:{w}']))
    bucket_rows.append(r)

audit_rows = []
for m, v in audit['overall'].items():
    audit_rows.append({'run': run, 'measure': m, 'n': v['n'], 'agree': v['agree'],
                       'rate': v['rate'], 'kappa': v['kappa']})

S = lambda k: sum(num(r[k]) for r in proj_rows)
# Known-correct links found by either tool: parity + differ (whichever is right) + each side's true only-links.
known = sum(num(r['parity']) + max(num(r['differ_cpg_true']), num(r['differ_joern_true']))
            + num(r['cpg_only_true']) + num(r['joern_only_true']) for r in proj_rows)
cpg_found = sum(num(r['parity']) + num(r['differ_cpg_true']) + num(r['cpg_only_true']) for r in proj_rows)
joern_found = sum(num(r['parity']) + num(r['differ_joern_true']) + num(r['joern_only_true']) for r in proj_rows)
ov = audit['overall']
def counts(tool):
    kinds = {r[f'{tool}_memory_counts'] for r in proj_rows}
    return kinds.pop() if len(kinds) == 1 else 'mixed'

runs_row = {
    'run': run, 'cpg_commit': projects[0]['cpgCommit'], 'joern_version': projects[0]['joernVersion'],
    'projects': len(proj_rows), 'graded_samples': len(graded),
    'cpg_links': int(S('cpg_links')), 'joern_links': int(S('joern_links')),
    'cpg_true_links': int(S('cpg_true_links')), 'joern_true_links': int(S('joern_true_links')),
    'cpg_precision': round(S('cpg_true_links') / S('cpg_links'), 4),
    'joern_precision': round(S('joern_true_links') / S('joern_links'), 4),
    'known_true_links': int(known),
    'cpg_found_share': round(cpg_found / known, 4), 'joern_found_share': round(joern_found / known, 4),
    'cpg_wall_s': round(S('cpg_wall_s'), 1), 'joern_wall_s': round(S('joern_wall_s'), 1),
    'cpg_cpu_s': round(S('cpg_cpu_s'), 1), 'joern_cpu_s': round(S('joern_cpu_s'), 1),
    'cpg_peak_rss_mb': max(num(r['cpg_rss_mb']) for r in proj_rows),
    'joern_peak_rss_mb': max(num(r['joern_rss_mb']) for r in proj_rows),
    'cpg_memory_counts': counts('cpg'), 'joern_memory_counts': counts('joern'),
    'audit_winner_kappa': ov['winner']['kappa'],
    'wins_cpg': int(S('wins_cpg')), 'wins_joern': int(S('wins_joern')),
    'wins_both': int(S('wins_both')), 'wins_neither': int(S('wins_neither')),
}

# ---------------------------------------------------------------- gap measures
# Each gap's size is a named measure computed from the run's own files, never typed by hand.

def run_projects():
    """(name, workspace dir) for every project of the run, from the run's copy of corpus.tsv."""
    out = []
    with open(os.path.join(run_dir, 'corpus.tsv')) as f:
        for line in f:
            if line.startswith('#') or not line.strip():
                continue
            name, d, sub = line.rstrip('\n').split('\t')[:3]
            if os.path.exists(os.path.join(run_dir, name, 'cmp-summary.json')):
                out.append((name, os.path.normpath(os.path.join(os.path.expanduser('~/projects/foss'), d, sub))))
    return sorted(out)

def jsonl(path):
    if not os.path.exists(path):
        return
    with open(path) as f:
        for line in f:
            if line.strip():
                yield json.loads(line)

def as_list(v):
    return v if isinstance(v, list) else [v]

def workspace_packages(ws):
    names = set()
    for root, dirs, files in os.walk(ws):
        dirs[:] = sorted(d for d in dirs if d not in ('node_modules', '.git'))
        if 'package.json' in files:
            try:
                n = json.load(open(os.path.join(root, 'package.json'))).get('name')
            except (ValueError, OSError):
                n = None
            if n:
                names.add(n)
    return names

def measure(metric):
    """Compute one named measure over every project of the run. Unknown names fail loudly."""
    kind, _, arg = metric.partition(':')
    projs = run_projects()
    if kind == 'joern_only_reason':
        # calls only Joern links, by cpg's unresolved reason
        return sum(1 for p, _ in projs for r in jsonl(os.path.join(run_dir, p, 'cmp-calls.jsonl'))
                   if r['bucket'] == 'joern-only' and arg in as_list(r.get('cpg', {}).get('reason')))
    if kind == 'workspace_imports_unresolved':
        # imports naming a sibling workspace package that cpg could not resolve (no-resolver)
        n = 0
        for p, ws in projs:
            pkgs = workspace_packages(ws)
            if not pkgs:
                continue
            for node in jsonl(os.path.join(run_dir, p, 'cpg-nodes.jsonl')):
                if node.get('type') != 'IMPORT':
                    continue
                d = node['data']
                src = d.get('source_text', '')
                if src.startswith('.'):
                    continue
                root = '/'.join(src.split('/')[:2]) if src.startswith('@') else src.split('/')[0]
                if root in pkgs and 'no-resolver' in as_list(d.get('resolution_reason')):
                    n += 1
        return n
    if kind == 'param_mismatch':
        return sum(json.load(open(os.path.join(run_dir, p, 'cmp-summary.json')))['methods']['params']['other']
                   for p, _ in projs)
    if kind == 'project_joern_only':
        # links and call sites only Joern has, in one project
        return sum(1 for r in jsonl(os.path.join(run_dir, arg, 'cmp-calls.jsonl'))
                   if r['bucket'] in ('joern-only', 'site:joern-only'))
    if kind == 'joern_false_links':
        return int(sum(num(r['joern_links']) - num(r['joern_true_links']) for r in proj_rows))
    if kind == 'cpg_only_site_kinds':
        kinds = arg.split('+')
        return sum((json.load(open(os.path.join(run_dir, p, 'cmp-summary.json')))['calls']
                    .get('cpgUnmatchedByKind') or {}).get(k, 0) for p, _ in projs for k in kinds)
    if kind == 'graded':
        # graded:<bucket>:<tool>=<verdict>
        bucket, cond = arg.split(':', 1)
        tool, verdict = cond.split('=')
        return sum(1 for r in graded if r['bucket'] == bucket and r[tool] == verdict)
    if kind == 'joern_truncated_files':
        # Python files where cpg has a function or call more than <arg> lines past the end of
        # Joern's <module> (LEARNINGS L-019). Code, not the module's extent, so a tail of comments
        # (django's locale formats.py) does not count.
        n = 0
        for p, _ in projs:
            jend = {}
            for m in jsonl(os.path.join(run_dir, p, 'joern-methods.jsonl')):
                if m.get('name') == '<module>' and m.get('file', '').endswith('.py'):
                    jend[m['file']] = m.get('lineEnd') or 0
            last = {}
            for node in jsonl(os.path.join(run_dir, p, 'cpg-nodes.jsonl')):
                d = node.get('data') or {}
                if node.get('type') in ('METHOD', 'CALL') and d.get('file') in jend and d.get('range'):
                    line = int(d['range'].split(':')[0])
                    last[d['file']] = max(last.get(d['file'], 0), line)
            n += sum(1 for f, line in last.items() if line - jend[f] > int(arg or 10))
        return n
    raise SystemExit(f'dashboard-data: unknown gap metric {metric!r}')

def merge_write(name, rows):
    """Replace this run's rows in out_dir/name, keep other runs' rows."""
    path = os.path.join(out_dir, name)
    keep = []
    if os.path.exists(path):
        with open(path, newline='') as f:
            keep = [r for r in csv.DictReader(f) if r.get('run') != run]
    # A row from before `*_memory_counts` has GNU time's figure: it was the only one then.
    for r in keep:
        for tool in ('cpg', 'joern'):
            for shown in (f'{tool}_rss_mb', f'{tool}_peak_rss_mb'):
                if shown in r and not r.get(f'{tool}_memory_counts'):
                    r[f'{tool}_memory_counts'] = ONE
                    if shown == f'{tool}_rss_mb':
                        r[f'{tool}_largest_process_mb'] = r[shown]
    allrows = keep + rows
    cols = list(dict.fromkeys(k for r in allrows for k in r))
    with open(path, 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        w.writerows(sorted(allrows, key=lambda r: r['run']))

merge_write('runs.csv', [runs_row])
merge_write('projects.csv', proj_rows)
merge_write('buckets.csv', bucket_rows)
merge_write('audit.csv', audit_rows)
with open(gaps_in, newline='') as f:
    gap_rows = [{'run': run, **{k: v for k, v in r.items() if k != 'metric'},
                 'size': measure(r['metric']), 'metric': r['metric']} for r in csv.DictReader(f)]
merge_write('gaps.csv', gap_rows)
print(json.dumps(runs_row, indent=1))
