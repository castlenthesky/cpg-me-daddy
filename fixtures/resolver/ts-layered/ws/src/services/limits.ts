import { DEFAULT_PATH, maxRows, Mode, Status } from '../database/db';
import type { Handler } from '../api/routes';

export const LIMIT: number = maxRows;
export let current: Status = Status.Active;
const draft: Handler[] = [];
