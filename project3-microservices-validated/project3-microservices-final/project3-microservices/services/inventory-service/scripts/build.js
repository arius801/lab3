const fs = require('node:fs');
const path = require('node:path');

const source = path.join(__dirname, '..', 'src');
const output = path.join(__dirname, '..', 'dist');
if (!fs.existsSync(path.join(source, 'server.js')) || !fs.existsSync(path.join(source, 'app.js'))) {
  throw new Error('Build failed: src/server.js and src/app.js are required');
}
fs.rmSync(output, { recursive: true, force: true });
fs.cpSync(source, output, { recursive: true });
console.log(`Build completed: ${path.relative(process.cwd(), output)}`);
