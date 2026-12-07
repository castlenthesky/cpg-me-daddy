export const DEFAULT_PATH = ':memory:';

export class Database {
  rows = [];
  #count = 0;
  static instances = 0;

  connect(path = DEFAULT_PATH) {
    this.path = path;
  }

  insert(row) {
    this.#count += 1;
    this.rows.push(row);
  }

  get size() {
    return this.#count;
  }

  all() {
    return this.rows;
  }
}
