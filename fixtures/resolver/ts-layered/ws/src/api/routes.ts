import { ItemService } from '../services/item_service';

export type Handler = (body: unknown) => unknown;

export class ItemAPI {
  private readonly service: ItemService;

  constructor(service: ItemService) {
    this.service = service;
  }

  createItem = async (body: { name: string }) => this.service.create(body.name);

  getItems(): unknown {
    return this.service.list();
  }
}

export function route(api: ItemAPI, path: string): Handler | undefined {
  return path === '/items' ? () => api.getItems() : undefined;
}
