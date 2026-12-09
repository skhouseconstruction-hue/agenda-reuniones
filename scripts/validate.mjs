import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const failures = [];
const pass = (message) => console.log(`✓ ${message}`);
const fail = (message) => failures.push(message);

const html = read('../index.html');
if (!/^<!doctype html>/i.test(html.trimStart())) fail('index.html no inicia con DOCTYPE.');
else pass('DOCTYPE HTML presente.');
if (!/<html\\b[^>]*lang=["']es["']/i.test(html)) fail('Falta idioma español en la etiqueta html.');
else pass('Idioma español declarado.');

const scriptPattern = /<script\\b([^>]*)>([\\s\\S]*?)<\\/script\\s*>/gi;
let match;
let inlineCount = 0;
let scriptCount = 0;
while ((match = scriptPattern.exec(html)) !== null) {
  scriptCount += 1;
  if (/\\bsrc\\s*=/.test(match[1])) continue;
  inlineCount += 1;
  try {
    new vm.Script(match[2], { filename: `index.html:inline-script-${inlineCount}` });
  } catch (error) {
    fail(`JavaScript incrustado #${inlineCount}: ${error.message}`);
  }
}
if (scriptCount === 0) fail('No se encontraron etiquetas script.');
else pass(`${scriptCount} etiquetas script detectadas; ${inlineCount} bloques JavaScript incrustados revisados.`);

for (const path of ['../literatura.js', '../sw.js']) {
  try {
    new vm.Script(read(path), { filename: path.slice(3) });
    pass(`${path.slice(3)}: sintaxis JavaScript válida.`);
  } catch (error) {
    fail(`${path.slice(3)}: ${error.message}`);
  }
}

try {
  const manifest = JSON.parse(read('../manifest.json'));
  if (!manifest.name || !manifest.start_url || !manifest.display) fail('manifest.json carece de campos PWA esenciales.');
  else pass('manifest.json válido y con campos PWA esenciales.');
} catch (error) {
  fail(`manifest.json: ${error.message}`);
}

if (!/<\\/html\\s*>/i.test(html)) fail('Falta el cierre de la etiqueta html.');
else pass('Cierre del documento HTML presente.');

if (failures.length) {
  console.error('\\nValidación fallida:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log('\\nValidación completada sin errores de sintaxis o estructura básica.');
}
