#!/usr/bin/env python3
"""Run a command and record the most memory all its processes held at one moment.

Usage: python3 -I tree-mem.py <out.json> <command> [args...]
Passes on the command's output and its exit status (128 + n when signal n ended it).

GNU time's "Maximum resident set size" is that of the LARGEST SINGLE process. cpg runs ty beside itself, one
server or two, and joern-parse a second JVM or astgen on some projects, so that figure can leave memory out.
This one is a sum over the command and every process under it, taken again and again; the peak is the
largest sum. A process whose parent has ended stays in it.

A page that the tool shares with programs outside it counts in full: it would be there for the tool alone. A page
that several processes of the tool share counts once. (PSS, which divides a page among all processes of the
machine, is the wrong measure here: with 87 other programs on the same node binary it gave 9 MB for an idle node
that holds 40.) So the sum is, over the processes of the tool:
  own memory     RSS without the pages of files, less what a fork still shares with its parent
  pages of files the program itself, libraries, mapped data: of each piece of a file, the most that one
                 process has of it
RSS is read at every sample and costs nothing. What is shared is in /proc/<pid>/smaps, and reading that walks all
the pages and holds the process up meanwhile (read at every sample, it made Joern 11% slower on 7 GB). So it is
read when a process has come or gone, while a fork shares memory with its parent, and otherwise for at most
READ_SHARE of the time. Where it may not be read the figure is RSS, and `countedByRss` names the process.
Linux only.

It is a lower bound of the true peak, as the kernel's figure for one process is (which the kernel keeps to within
about 1 MB). Between two readings, the pages of files that a process has taken in since count only when no other
process of the tool runs the same program. Of a library that two different programs load, such a page can count
twice until the next reading (libc and its like, 2 MB).

It is a sample: a peak shorter than the gap between two samples can be missed. `longestGapS` says what the
longest gap was. GNU time's figure is kept by the kernel and misses nothing, so for a tool that is one
process it can be a little higher than this one.

Writes: peakMB; atPeakS, when that was; atPeak, each process then, the largest first, as {command, mb};
samples; everyS; longestGapS; sharedReadS, the seconds spent reading what is shared; countedByRss.
"""
import ctypes, json, os, subprocess, sys, time

EVERY_S = 0.2
READ_SHARE = 0.005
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


def resident_kb(pid):
    """(own memory, pages of files) of a process, as they are now."""
    statm = read(pid, 'statm')
    if not statm:
        return 0, 0
    _, resident, files = statm.split()[:3]
    return (int(resident) - int(files)) * PAGE_KB, int(files) * PAGE_KB


def program_of(pid):
    try:
        return os.readlink(f'/proc/{pid}/exe')
    except OSError:
        return None


def mappings(pid):
    """What smaps says: (KB of own memory that other processes have too, {piece of a file: KB}); None, not ours."""
    smaps = read(pid, 'smaps')
    if not smaps:
        return None
    shared, files, piece, kb = 0, {}, None, {}
    for line in smaps.splitlines():
        words = line.split()
        if not words[0].endswith(b':'):
            # 7f00-7f10 r--p <offset> <device> <inode> <path>; inode 0 is no file.
            piece = (words[3], words[4], words[2]) if words[4] != b'0' else None
            continue
        if words[0] in (b'Rss:', b'Pss:', b'Anonymous:'):
            kb[words[0]] = int(words[1])
        if words[0] == b'Anonymous:':
            if piece is None:
                shared += kb[b'Rss:'] - kb[b'Pss:']
            else:
                # The pages of a file that the process has written to are its own.
                files[piece] = files.get(piece, 0) + kb[b'Rss:'] - kb[b'Anonymous:']
    return shared, files


class Shared:
    """What the processes of the tool share with each other, as it was when it was last read."""

    def __init__(self, tree):
        read_now = {pid: mappings(pid) for pid in tree}
        self.unread = {pid for pid, found in read_now.items() if found is None}
        found = {pid: m for pid, m in read_now.items() if m}
        self.own = {pid: shared for pid, (shared, _) in found.items()}
        self.forked = any(kb > 1024 for kb in self.own.values())
        most = {}
        for pid, (_, files) in found.items():
            for piece, kb in files.items():
                if kb > most.get(piece, (0, None))[0]:
                    most[piece] = (kb, pid)
        self.files = {pid: sum(files.values()) for pid, (_, files) in found.items()}
        self.elsewhere = {
            pid: sum(kb for piece, kb in files.items() if most.get(piece, (0, pid))[1] != pid)
            for pid, (_, files) in found.items()
        }
        programs = [program_of(pid) for pid in tree]
        self.alone = {pid for pid, program in zip(tree, programs) if programs.count(program) == 1}

    def counts_kb(self, pid):
        """What the process adds to the sum now."""
        own, files = resident_kb(pid)
        if pid in self.unread:
            return own + files
        if pid not in self.alone:
            files = min(files, self.files[pid])
        return max(0, own - self.own[pid]) + max(0, files - self.elsewhere[pid])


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
    shared, known, due, read_s = None, None, start, 0.0
    while True:
        now = time.monotonic()
        longest, last = max(longest, now - last), now
        tree = descendants(os.getpid())
        if now >= due or known != set(tree) or shared.forked:
            begun = time.monotonic()
            shared, known = Shared(tree), set(tree)
            took = time.monotonic() - begun
            read_s += took
            due = begun + took / READ_SHARE
        held = []
        for pid in tree:
            kb = shared.counts_kb(pid)
            if kb:
                held.append((kb, command_of(pid)))
                if pid in shared.unread:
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
            'sharedReadS': round(read_s, 3),
            'countedByRss': sorted(by_rss),
        }, f, indent=1)
        f.write('\n')
    return child.returncode if child.returncode >= 0 else 128 - child.returncode


if __name__ == '__main__':
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    sys.exit(main(sys.argv[1], sys.argv[2:]))
