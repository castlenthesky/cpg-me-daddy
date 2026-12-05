import React, { useState } from 'react';
import type { Item } from '../api/types';
export { default as Button } from './button';

export function ItemList(items: Item[]) {
  const [open, setOpen] = useState(false);
  return <ul onClick={() => setOpen(!open)}>{count(items)}</ul>;
}
