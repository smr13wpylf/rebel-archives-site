/* Helpers for the staged-restore suites (D-025 P2): backup files written the way the app writes them, from synthetic libraries. Node only.
   Invented content only. */
const fs = require('fs'), path = require('path');
const Backup = require('../../js/backup.js');

/* Write `lib` as a backup (one file, or `parts` files of a set) into `dir`; resolves the file paths in order. A backup without the
   integrity trailer (an "earlier version" backup) when trailer === false. */
async function writeBackup(dir, name, lib, o) {
  o = o || {};
  fs.mkdirSync(dir, { recursive: true });
  const parts = o.parts || 1, books = lib.books, per = Math.ceil(books.length / parts), files = [], setId = parts > 1 ? Backup.randomId() : '';
  const meta = {}; Object.keys(lib).forEach(k => { if (k !== 'books') meta[k] = lib[k]; });
  if (o.trailer === false) {
    const f = path.join(dir, name + '.json'); fs.writeFileSync(f, JSON.stringify(lib, null, 2)); return [f];
  }
  for (let i = 0; i < parts; i++) {
    const slice = books.slice(i * per, (i + 1) * per);
    const set = parts > 1 ? { id: setId, part: i + 1, parts, books: books.length, chapters: Backup.countChapters(books) } : null;
    const r = await Backup.writePart({ meta: Object.assign({}, meta), books: slice, set });
    const f = path.join(dir, parts > 1 ? name + '-part-' + (i + 1) + '-of-' + parts + '.json' : name + '.json');
    fs.writeFileSync(f, Buffer.from(await r.blob.arrayBuffer()));
    files.push(f);
  }
  return files;
}

module.exports = { writeBackup };
