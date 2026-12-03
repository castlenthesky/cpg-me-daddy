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
