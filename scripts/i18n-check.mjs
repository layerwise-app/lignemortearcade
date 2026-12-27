// Checks that every text passed to t() / tn() / tx() has a translation in
// every locale, with the same placeholders. `--list` prints the texts with
// where they are used (for translators).
import fs from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';

const ROOTS = ['src/game', 'src/routes/index.tsx'];
const LOCALES = ['es', 'fr', 'zh'];
const problems = [];
const texts = new Map(); // key -> { plural?: string, places: string[] }

function files(target) {
  if (fs.statSync(target).isFile()) return [target];
  return fs.readdirSync(target).flatMap((name) => {
    const full = path.join(target, name);
    if (fs.statSync(full).isDirectory()) return full.includes('i18n') ? [] : files(full);
    return /\.tsx?$/.test(name) && !name.endsWith('.d.ts') ? [full] : [];
  });
}

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const key in node) {
    if (key === 'loc') continue;
    const value = node[key];
    if (Array.isArray(value)) value.forEach((child) => walk(child, visit));
    else if (value && typeof value.type === 'string') walk(value, visit);
  }
}

const literal = (node) =>
  node?.type === 'StringLiteral'
    ? node.value
    : node?.type === 'TemplateLiteral' && node.expressions.length === 0
      ? node.quasis[0].value.cooked
      : null;

for (const file of ROOTS.flatMap(files)) {
  const source = fs.readFileSync(file, 'utf8');
  if (!/from ['"][^'"]*i18n['"]/.test(source)) continue;
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] });
  walk(ast.program, (node) => {
    if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') return;
    const name = node.callee.name;
    if (name !== 't' && name !== 'tn' && name !== 'tx') return;
    const place = file + ':' + node.loc.start.line;
    const args = node.arguments.map(literal);
    const needed = name === 't' ? 1 : 2;
    if (args.slice(0, needed).some((value) => value === null)) {
      problems.push(place + ': ' + name + '() needs string literals');
      return;
    }
    const key = name === 'tx' ? args[0] + '::' + args[1] : args[0];
    const entry = texts.get(key) ?? { places: [] };
    if (name === 'tn') entry.plural = args[1];
    entry.places.push(place);
    texts.set(key, entry);
  });
}

if (process.argv.includes('--list')) {
  const list = [...texts].map(([key, { plural, places }]) => ({ key, ...(plural ? { plural } : {}), places }));
  console.log(JSON.stringify(list, null, 1));
  process.exit(0);
}

const placeholders = (text) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort().join(' ');
const englishOf = (key) => (key.includes('::') ? key.slice(key.indexOf('::') + 2) : key);

for (const locale of LOCALES) {
  const module = await import(path.resolve('src/game/i18n/locales/' + locale + '.ts'));
  const dictionary = module[locale];
  for (const [key, { plural, places }] of texts) {
    const entry = dictionary[key];
    const where = locale + ' "' + key + '" (' + places[0] + ')';
    if (entry === undefined) {
      problems.push('missing: ' + where);
      continue;
    }
    const forms = typeof entry === 'string' ? [entry] : Object.values(entry);
    if (plural && typeof entry === 'string' && locale !== 'zh')
      problems.push('needs { one, other } forms: ' + where);
    if (typeof entry !== 'string' && typeof entry.other !== 'string') problems.push('no "other" form: ' + where);
    const expected = placeholders(englishOf(key) + (plural ?? ''));
    for (const form of forms) {
      if (!form.trim()) problems.push('empty: ' + where);
      const extra = placeholders(form).split(' ').filter((name) => name && !expected.includes(name));
      if (extra.length) problems.push('unknown placeholder ' + extra.join(' ') + ': ' + where);
      if (!plural && placeholders(form) !== expected) problems.push('placeholders differ: ' + where);
      if (/[<>"]/.test(form) && !/[<>"]/.test(englishOf(key))) problems.push('markup or double quote: ' + where);
    }
  }
  for (const key of Object.keys(dictionary)) if (!texts.has(key)) problems.push('unused: ' + locale + ' "' + key + '"');
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error('\n' + problems.length + ' problem(s) in ' + texts.size + ' texts');
  process.exit(1);
}
console.log('i18n: ' + texts.size + ' texts, ' + LOCALES.length + ' locales, all complete');
