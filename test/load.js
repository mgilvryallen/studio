// Load the browser source files into one Node context, the way the page does.
const fs = require('fs'), vm = require('vm'), path = require('path');
module.exports = function load(...names) {
  const ctx = { Math, Float32Array, Float64Array, Int32Array, Uint32Array, Uint8Array, Array, Object, console, NaN, Infinity, isFinite };
  vm.createContext(ctx);
  for (const n of names) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', n), 'utf8') + `\n;globalThis.__last=1;`, ctx, { filename: n });
  return ctx;
};
