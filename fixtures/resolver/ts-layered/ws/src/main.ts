import { ItemAPI, route } from './api/routes';
import { Database } from './database/db';
import { ItemService } from './services/item_service';

export async function main(argv: string[]): Promise<void> {
  const db = new Database();
  db.connect(argv[0] ?? ':memory:');
  const api = new ItemAPI(new ItemService(db));
  await api.createItem({ name: 'widget' });
  route(api, '/items')?.({});
}

void main(process.argv.slice(2));
