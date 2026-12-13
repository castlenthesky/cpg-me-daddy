// BMO-247 follow-up (decision 439): a parameter named `undefined` is an identifier parameter.
export function bare(undefined, x) {
  return x === undefined;
}
export function withDefault(undefined = 1, x = 2) {
  return x;
}
export function rest(x, ...undefined) {
  return x;
}
export function keywords(async, of, get, set) {
  return async + of + get + set;
}
export const arrow = (undefined, y) => y;
export const expression = function (window, undefined) {
  return window;
};
export class Box {
  constructor(undefined, size) {
    this.size = size;
  }
  pick(undefined, key) {
    return key;
  }
  static of(undefined) {
    return undefined;
  }
}
