// TEST-ONLY ORACLE (sprint 15L): a frozen copy of `betweenness` of packages/engine/src/analyze/centrality.ts
// at master 3af6d842, before its edges lay in one array. centrality-betweenness.test.ts holds the shipped one
// to it, bit for bit. Never edit it to make that test pass.

/** `list[i]` for an `i` known to be in range. */
function at<T>(list: ArrayLike<T>, i: number): T {
  const value = list[i];
  if (value === undefined) throw new RangeError('value missing');
  return value;
}

/** Exact betweenness of `out`, as the shipped one's doc comment says it. */
export function betweenness(out: readonly (readonly number[])[]): number[] {
  const n = out.length;
  const result = Array.from<number>({ length: n }).fill(0);
  if (n <= 2) return result;
  const dist = new Int32Array(n).fill(-1);
  const sigma = new Float64Array(n);
  const delta = new Float64Array(n);
  const order = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    let size = 0;
    dist[s] = 0;
    sigma[s] = 1;
    order[size++] = s;
    for (let head = 0; head < size; head++) {
      const v = at(order, head);
      const next = at(dist, v) + 1;
      for (const w of at(out, v)) {
        if (at(dist, w) < 0) {
          dist[w] = next;
          order[size++] = w;
        }
        if (dist[w] === next) sigma[w] = at(sigma, w) + at(sigma, v);
      }
    }
    for (let k = size - 1; k >= 0; k--) {
      const v = at(order, k);
      const next = at(dist, v) + 1;
      let sum = 0;
      for (const w of at(out, v)) {
        if (dist[w] === next) sum += (at(sigma, v) / at(sigma, w)) * (1 + at(delta, w));
      }
      delta[v] = sum;
      if (v !== s) result[v] = at(result, v) + sum;
    }
    for (let k = 0; k < size; k++) {
      const v = at(order, k);
      dist[v] = -1;
      sigma[v] = 0;
      delta[v] = 0;
    }
  }
  const scale = 1 / ((n - 1) * (n - 2));
  return result.map((value) => value * scale);
}
