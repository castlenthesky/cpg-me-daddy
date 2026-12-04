export interface Row {
  id: number;
  name: string;
}

export class Database {
  private readonly rows: Row[] = [];

  connect(path: string): void {}

  insert(name: string): Row {
    const row = { id: this.rows.length + 1, name };
    this.rows.push(row);
    return row;
  }

  all(): Row[] {
    return [...this.rows];
  }
}

export enum Status {
  Active,
  Archived = 'archived',
}

export const DEFAULT_PATH = ':memory:';
const MAX_ROWS = 1000;
export { MAX_ROWS as maxRows };

// One name, two meanings (a value and a type): an import of it is refused (decision 193).
export const Mode = 'fast';
export type Mode = 'fast' | 'slow';
