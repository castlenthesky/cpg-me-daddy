export interface Point {
  x: number;
  readonly y?: number;
  move(dx: number, dy: number): Point;
}
export interface Point {
  z: number;
}
export type Pair = [Point, Point];
export enum Dir {
  Up,
  Down = 'down',
}
const enum Bit { On = 1 }
export default interface Shape { area(): number }
const ORIGIN = 0;
export { ORIGIN as origin };
export function make(): void {
  type Local = string;
}
