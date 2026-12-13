// BMO-247: a destructuring pattern is one parameter in params_count, with no PARAM of its own.
export function objectAndPlain({ a, b }, c) {
  return a + b + c;
}
export function arrayWithDefault([x, y] = [0, 0], z = 1) {
  return x + y + z;
}
export function nested({ a: { b } }, [[c]], ...rest) {
  return b + c + rest.length;
}
export function restPattern(first, ...[second, third]) {
  return first + second + third;
}
export const arrow = ({ a }, [b] = [2]) => a + b;
export const expression = function ({ a } = {}) {
  return a;
};
export class Widget {
  constructor(store, { size } = {}) {
    this.size = size;
  }
  render({ title }, [first, ...others]) {
    return title + first + others.length;
  }
  static of(...[options]) {
    return options;
  }
}
