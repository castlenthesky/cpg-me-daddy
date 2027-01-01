#!/usr/bin/env python3
"""Run a command and record the most memory all its processes held at one moment.

Usage: python3 -I tree-mem.py <out.json> <command> [args...]
Passes on the command's output and its exit status (128 + n when signal n ended it).

GNU time's "Maximum resident set size" is that of the LARGEST SINGLE process. cpg runs ty beside itself and
joern-parse starts its language frontend in a second JVM, so that figure leaves memory out for both tools.
This one is a sum over the command and every process under it, taken again and again; the peak is the
largest sum. A process whose parent has ended stays in it.

Per process it is PSS: the process's own pages, and of a page that n processes share the nth part, so nothing
counts twice. Reading PSS (/proc/<pid>/smaps_rollup) walks all the pages, 15 to 30 ms for each GB, and holds
up the process meanwhile: read at every sample it made Joern 11% slower on 7 GB. So a sample reads RSS, which
costs nothing, and takes off what the process shared (RSS - PSS) when PSS was last read. PSS is read again
when a process has come or gone, and otherwise as often as PSS_SHARE of the time allows. Where PSS may not be
read the figure is RSS, and `countedByRss` names the process. Linux only.

It is a sample: a peak shorter than the gap between two samples can be missed. `longestGapS` says what the
longest gap was. GNU time's figure is kept by the kernel and misses nothing, so for a tool that is one
process it can be a little higher than this one.

Writes: peakMB; atPeakS, when that was; atPeak, each process then, the largest first, as {command, mb};
samples; everyS; longestGapS; pssReadS, the seconds spent reading PSS; countedByRss.
"""
import ctypes, json, os, subprocess, sys, time

EVERY_S = 0.2
PSS_SHARE = 0.005
PR_SET_CHILD_SUBREAPER = 36
PAGE_KB = os.sysconf('SC_PAGE_SIZE') // 1024


def read(pid, name):
    """A file of /proc/<pid>, or None when the process is gone or the file is not ours to read."""
    try:
        with open(f'/proc/{pid}/{name}', 'rb') as f:
            return f.read()
    except OSError:
        return None


def descendants(root):
    children = {}
    for pid in filter(str.isdigit, os.listdir('/proc')):
        stat = read(pid, 'stat')
        if stat:
            # The name in parentheses may hold spaces and parentheses itself; the parent is two fields on.
            children.setdefault(int(stat[stat.rindex(b')') + 2:].split()[1]), []).append(int(pid))
    out, todo = [], [root]
    while todo:
        found = children.get(todo.pop(), [])
        out += found
        todo += found
    return out


def rss_kb(pid):
    statm = read(pid, 'statm')
    return int(statm.split()[1]) * PAGE_KB if statm else 0


def shared_kb(pid):
    """What to take off the RSS of a process to get its PSS; None when PSS may not be read."""
    field = {line.split()[0]: line.split()[1] for line in (read(pid, 'smaps_rollup') or b'').splitlines()[1:]}
    return int(field[b'Rss:']) - int(field[b'Pss:']) if b'Pss:' in field else None


def command_of(pid):
    """The program and the first word that says what it runs: `node cpg-dump.mjs`, `java io.joern...`."""
    args = [a.decode(errors='replace') for a in (read(pid, 'cmdline') or b'').split(b'\0') if a]
    if not args:
        return '?'
    # A class path is a list of files with a colon between them, or a folder's `*`.
    what = next((a for a in args[1:] if not a.startswith('-') and ':' not in a and '*' not in a), '')
    return f'{os.path.basename(args[0])} {os.path.basename(what)[:80]}'.strip()


def main(out, command):
    if os.path.exists(out):
        os.remove(out)
    # A process whose parent ends becomes ours, not init's, and so stays under this one.
    ctypes.CDLL(None).prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)
    try:
        child = subprocess.Popen(command)
    except OSError as error:
        print(f'tree-mem.py: {command[0]}: {error.strerror}', file=sys.stderr)
        return 127
    start = last = time.monotonic()
    peak, at_peak, peak_s, samples, longest, by_rss = 0, [], 0.0, 0, 0.0, set()
    shared, pss_due, pss_read_s = {}, start, 0.0
    while True:
        now = time.monotonic()
        longest, last = max(longest, now - last), now
        tree = descendants(os.getpid())
        if now >= pss_due or shared.keys() != set(tree):
            begun = time.monotonic()
            shared = {pid: shared_kb(pid) for pid in tree}
            took = time.monotonic() - begun
            pss_read_s += took
            pss_due = begun + took / PSS_SHARE
        held = []
        for pid in tree:
            kb = rss_kb(pid)
            if kb:
                held.append((max(0, kb - (shared[pid] or 0)), command_of(pid)))
                if shared[pid] is None:
                    by_rss.add(held[-1][1])
        total = sum(kb for kb, _ in held)
        samples += 1
        if total > peak:
            peak, at_peak, peak_s = total, held, now - start
        try:
            child.wait(timeout=max(0.0, now + EVERY_S - time.monotonic()))
            break
        except subprocess.TimeoutExpired:
            pass
    with open(out, 'w') as f:
        json.dump({
            'peakMB': round(peak / 1024),
            'atPeakS': round(peak_s, 1),
            'atPeak': [{'command': c, 'mb': round(kb / 1024)} for kb, c in sorted(at_peak, reverse=True)],
            'samples': samples,
            'everyS': EVERY_S,
            'longestGapS': round(longest, 3),
            'pssReadS': round(pss_read_s, 3),
            'countedByRss': sorted(by_rss),
        }, f, indent=1)
        f.write('\n')
    return child.returncode if child.returncode >= 0 else 128 - child.returncode


if __name__ == '__main__':
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    sys.exit(main(sys.argv[1], sys.argv[2:]))
