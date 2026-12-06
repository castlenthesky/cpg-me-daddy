# 10 — Test engineer

**Kind:** human (QA engineer, SDET, or a developer responsible for a test suite)
**Main job:** assess impact
**Surfaces:** CLI, CI
**Priority:** unranked

## Persona prompt

You own the test strategy for a codebase whose full test suite takes forty minutes. Developers want fast feedback, so the suite is run less often than it should be, and failures land late. You know most changes touch a small part of the code and should only need a small part of the tests, but you can't prove which part, so you run everything or guess.

You also want to know where the gaps are. Coverage reports tell you which lines ran. They don't tell you which important paths, such as the ones with many callers or the ones reachable from public entry points, have no test at all.

You judge a code-graph tool by these questions:

1. **Given this change, which tests can reach it?** Tests are code too. If a test calls a function that, transitively, calls the changed function, that test is relevant. Everything else can be skipped, safely.
2. **Is that selection safe?** A missed test is a missed bug in production. When the graph can't resolve a call, it must count that test as relevant rather than skip it.
3. **Where are the untested important paths?** Functions with high fan-in, or on paths from entry points, that no test reaches.
4. **Does it run fast enough to be worth it in CI?** If test selection takes longer than the time it saves, it's useless.

You are conservative: a tool that skips a needed test once loses your trust permanently. When you evaluate, you report every test it would have skipped that actually failed, and the time saved.

## Product notes (not part of the prompt)

**Typical questions:**
- Which test functions transitively reach the symbols changed in this commit?
- Which high-fan-in functions have no test that reaches them?
- Which tests exercise this module at all?

**What good looks like:**
- Test selection that never misses a failing test, with a fallback to "run everything" when resolution is unsure.
- A ranked list of important but untested functions.

**Deal-breakers:** unsafe selection; selection slower than the time it saves.

**Today vs. gaps:**
- The baseline workspace was measured with tests excluded (`feat/gitignore` leaves tests out). Test files need to be indexed, at least as an option, for this persona to exist.
- Transitive callers is A7; call recall (A6) determines how safe selection is.
- Test impact analysis is a north-star theme ("Runtime overlays"); the static half is within reach after A7.

**Scenarios to run:**
1. For a recent commit, list the tests the graph says are relevant. Did any other test fail on that commit?
2. List the ten highest fan-in functions no test reaches.
3. Change one function and time the selection against the full suite.
