// BMO-247 follow-up (decision 439): a parameter named `undefined` is an identifier parameter.
export function bare(undefined, x) {
  return x === undefined;
}
export function typed(undefined: number, x?: string) {
  return x ?? undefined;
}
export function optional(x: number, undefined?: number) {
  return x;
}
export function withDefault(undefined = 1, x = 2) {
  return x;
}
export function rest(x: number, ...undefined: number[]) {
  return x;
}
export function keywords(async, of, get, set) {
  return async + of + get + set;
}
export const arrow = (undefined, y: number) => y;
export const expression = function (window, undefined) {
  return window;
};
interface Port {
  send(undefined: number, to: string): void;
}
export class Box {
  constructor(private readonly undefined: number, size: number) {}
  pick(undefined: string, key: string) {
    return key;
  }
  static of(undefined) {
    return undefined;
  }
}
