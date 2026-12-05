const fs = require('node:fs');
const path = require('node:path');
const source = path.join(__dirname, '..', 'src');
const output = path.join(__dirname, '..', 'dist');
if (!fs.existsSync(path.join(source, 'app.js')) || !fs.existsSync(path.join(source, 'server.js'))) {
  throw new Error('Build failed: broker source files are missing');
}
fs.rmSync(output, { recursive: true, force: true });
fs.cpSync(source, output, { recursive: true });
console.log(`Build completed: ${path.relative(process.cwd(), output)}`);
