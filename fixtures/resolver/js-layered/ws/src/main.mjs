import * as routes from './api/routes.mjs';
import { Database, DEFAULT_PATH as path } from './database/db.js';
import service from './services/item_service.cjs';
export { route } from './api/routes.mjs';

export async function main(argv, { verbose } = {}, ...rest) {
  const db = new Database();
  db.connect(argv[0] ?? path);
  const api = new routes.ItemAPI(new service.ItemService(db));
  if (verbose) console.log(rest);
  return await api.getItems();
}

main(process.argv.slice(2));
