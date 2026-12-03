import type { Row } from '../database/db';
import { Database } from '../database/db';

export class ItemService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async create(name: string, tags: string[] = []): Promise<Row> {
    return this.db.insert(name);
  }

  list(): Row[] {
    return this.db.all();
  }
}

export const greet = (name: string): string => `hello, ${name}`;
