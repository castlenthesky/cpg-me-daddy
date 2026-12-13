// BMO-247: a destructuring pattern is one parameter in params_count, with no PARAM of its own.
export function objectAndPlain({ a, b }: Opts, c: number) {
  return a + b + c;
}
export function arrayWithDefault([x, y]: number[] = [0, 0], z = 1) {
  return x + y + z;
}
export function nested({ a: { b } }: Deep, [[c]]: number[][], ...rest: string[]) {
  return b + c + rest.length;
}
export function restPattern(first: string, ...[second, third]: string[]) {
  return first + second + third;
}
export function withThis(this: Window, { a } = { a: 1 }) {
  return a;
}
export const arrow = ({ a }: Opts, [b] = [2]) => a + b;
export const single = ({ a }: Opts) => a;
export interface Port {
  send({ to, body }: Message, retries?: number): void;
}
export class Widget {
  constructor(private readonly store: Store, { size }: Options = {}) {}
  render({ title }: Props, [first, ...others]: Row[]) {
    return title + first + others.length;
  }
  static of(...[options]: Options[]) {
    return options;
  }
}
