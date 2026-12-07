import { createRequire } from 'node:module';
import { ItemService } from '../services/item_service.cjs';

const require = createRequire(import.meta.url);
const defaults = require('../defaults.json');

class Router {
  routes = [];

  add(path, handler) {
    this.routes.push({ path, handler });
  }
}

export class ItemAPI extends Router {
  service;

  constructor(service) {
    super();
    this.service = service;
  }

  getItems() {
    return this.service.list();
  }
}

export const route = (api, path = defaults.root) => api.add(path, api.getItems);
