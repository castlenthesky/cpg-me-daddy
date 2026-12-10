import { y } from './b';
export const load = () => import('./b');
setTimeout(() => import('./c'));
const m = import(name);
