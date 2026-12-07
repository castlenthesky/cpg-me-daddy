'use strict';
const path = require('node:path');
const { format, inspect: show } = require('node:util');
require('./polyfill.cjs');

class ItemService {
  constructor(db) {
    this.db = db;
  }

  create(name, ...tags) {
    return this.db.insert(format('%s', name), tags);
  }

  list() {
    const rows = this.db.all();
    return rows.map((row) => show(row));
  }
}

function load(file) {
  const { readFileSync } = require('node:fs');
  return readFileSync(path.join(__dirname, file), 'utf8');
}

module.exports = { ItemService, load };
