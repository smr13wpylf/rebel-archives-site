/* Writes two synthetic backup files for device testing, into tests/device/out/
   (ignored by git, never published):
     synthetic-<N>mb.json  a "this device" library (~91 MB), to restore into an empty app
     synthetic-<N>mb.json  a file (~65 MB) to merge into it: together, the 156 MB case
   node tests/device/make-sample.js [newBooksInTheFile]
   Invented content only. Pass a smaller number (e.g. 10) for a quick first run. */
const fs = require('fs'), path = require('path');
const scenario = require('../fixtures/scale-scenario.js');

const newBooks = Number(process.argv[2]) || 68;
const out = path.join(__dirname, 'out');
fs.mkdirSync(out, { recursive: true });
const { left, right } = scenario.build(newBooks);
// Named by real size, so a quick run never produces a file that claims to be bigger than it is.
const write = (prefix, lib) => {
  const text = JSON.stringify(lib, null, 2), name = 'synthetic-' + Math.round(text.length / 1e6) + 'mb.json';
  fs.writeFileSync(path.join(out, name), text);
  console.log(prefix.padEnd(30), name.padEnd(22), (text.length / 1e6).toFixed(1) + ' MB');
};
write('this device (restore this first)', left);
write('the file (then merge this)', right);
console.log('\nServe them with: node tests/device/serve.js   then open /tests/device/out/<name> on the device.');
