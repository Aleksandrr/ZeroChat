#!/usr/bin/env node
// =============================================================================
// complexity-report.mjs — ub-mode ворота «CRAP < 10», TS-эквивалент crapper.
//
// CRAP = comp² × (1 − cov)³ + comp (Alberto Savoia). При высоком покрытии
// (база zerochat) CRAP → comp, поэтому пер-итерационный гейт — цикломатическая
// сложность; полный CRAP — ручная сводка complexity × coverage при разборе
// худших функций. Пороги и рэтчет: RULES.md, Приложение Д.
//
// Zero-dep: парсит исходники компилятором TypeScript из node_modules фронтенда
// (fallback — бэкенда). Никаких новых зависимостей (§4, Subtract Before You Add).
//
// Использование (из корня репо):
//   node scripts/ub/complexity-report.mjs frontend/src backend/src
//   node scripts/ub/complexity-report.mjs --max 10 --fail-over 24 --json out.json frontend/src backend/src
//
// Выход: таблица топ-функций + счётчики; код 1 — только при нарушении
// --fail-over (рэтчет-гейт: «не хуже базлайна»), долг > --max — отчётный.
// =============================================================================
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);

function loadTypescript() {
  const candidates = ['frontend', 'backend'].map((p) =>
    path.resolve(process.cwd(), p, 'node_modules', 'typescript'),
  );
  candidates.push('typescript'); // если запущено внутри пакета
  for (const c of candidates) {
    try {
      return require(c);
    } catch {
      /* следующий кандидат */
    }
  }
  console.error('typescript не найден: сначала npm ci (frontend/backend)');
  process.exit(2);
}

const ts = loadTypescript();

// --- аргументы ----------------------------------------------------------------
const args = process.argv.slice(2);
let max = 10; // долг: функции выше — кандидаты на разбиение (убрать/покрыть)
let failOver = null; // рэтчет: выше — красный гейт
let jsonOut = null;
const dirs = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--max') max = Number(args[++i]);
  else if (args[i] === '--fail-over') failOver = Number(args[++i]);
  else if (args[i] === '--json') jsonOut = args[++i];
  else dirs.push(args[i]);
}
if (dirs.length === 0) {
  console.error('Укажи хотя бы одну директорию: frontend/src backend/src');
  process.exit(2);
}

// --- сбор файлов ---------------------------------------------------------------
const EXCLUDE = [
  /(^|\/)node_modules(\/|$)/,
  /(^|\/)dist(\/|$)/,
  /(^|\/)coverage(\/|$)/,
  /(^|\/)__tests__(\/|$)/,
  /(^|\/)generated(\/|$)/,
  /\.(test|spec)\.[tj]sx?$/,
  /\.d\.ts$/,
  /(^|\/)vite-env\.ts$/,
];

function collect(dir, acc) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collect(full, acc);
    } else if (/\.(ts|tsx)$/.test(entry) && !EXCLUDE.some((re) => re.test(full))) {
      acc.push(full);
    }
  }
  return acc;
}

// --- цикломатическая сложность --------------------------------------------------
// eslint-совместимая схема: 1 + ветвления. CaseClause — каждый case (default не
// считается), CatchClause — +1, тернарник — +1, &&/||/?? — +1. Вложенные
// функции считаются отдельно и не увеличивают внешнюю.
const BRANCH_NODES = new Set([
  'IfStatement',
  'ForStatement',
  'ForOfStatement',
  'ForInStatement',
  'WhileStatement',
  'DoStatement',
  'CaseClause',
  'CatchClause',
  'ConditionalExpression',
]);
const LOGICAL_OPS = new Set(['&&', '||', '??']);

function complexityOf(fnNode) {
  let comp = 1;
  const visit = (node) => {
    if (
      (node.kind === ts.SyntaxKind.FunctionDeclaration ||
        node.kind === ts.SyntaxKind.FunctionExpression ||
        node.kind === ts.SyntaxKind.ArrowFunction ||
        node.kind === ts.SyntaxKind.MethodDeclaration) &&
      node !== fnNode
    ) {
      return; // вложенная функция — отдельная запись
    }
    if (BRANCH_NODES.has(ts.SyntaxKind[node.kind])) comp++;
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.getText();
      if (LOGICAL_OPS.has(op)) comp++;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(fnNode, visit);
  return comp;
}

function describe(node, file, sf) {
  const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  let name = '<anonymous>';
  if (node.name && node.name.getText(sf)) name = node.name.getText(sf);
  const parent = node.parent;
  let scope = '';
  if (parent && ts.isMethodDeclaration(parent) && parent.name) {
    scope = parent.name.getText(sf) + '.';
  } else if (parent && ts.isPropertyAssignment(parent) && parent.name) {
    scope = parent.name.getText(sf) + ':';
  }
  return { name: scope + name, file, line };
}

// --- обход ---------------------------------------------------------------------
const results = [];
const files = dirs.flatMap((d) => collect(path.resolve(d), []));

for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const scriptKind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind);

  const visit = (node) => {
    const isFn =
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node);
    if (isFn && node.body) {
      const meta = describe(node, path.relative(process.cwd(), file), sf);
      results.push({ ...meta, comp: complexityOf(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

// --- отчёт -----------------------------------------------------------------------
results.sort((a, b) => b.comp - a.comp);
const over = results.filter((r) => r.comp > max);
const currentMax = results.length ? results[0].comp : 0;

console.log(`Функций: ${results.length} · выше ${max}: ${over.length} (долг) · максимум: ${currentMax}`);
console.log('');
console.log('Топ-25 по сложности:');
for (const r of results.slice(0, 25)) {
  const flag = r.comp > max ? ' ⚠' : '';
  console.log(`  ${String(r.comp).padStart(3)}  ${r.file}:${r.line}  ${r.name}${flag}`);
}

if (jsonOut) {
  writeFileSync(
    jsonOut,
    JSON.stringify(
      { generatedAt: new Date().toISOString(), total: results.length, max, overThreshold: over.length, currentMax, functions: results },
      null,
      2,
    ),
  );
  console.log(`\nJSON: ${jsonOut}`);
}

if (failOver !== null && currentMax > failOver) {
  console.error(`\nГЕЙТ КРАСНЫЙ: максимум ${currentMax} > рэтчета ${failOver} (RULES.md, Приложение Д).`);
  console.error('Чини функцию-нарушителя или (после рефакторинга вниз) обнови базлайн scripts/ub/baselines/.');
  process.exit(1);
}
if (failOver !== null && currentMax < failOver) {
  console.log(`\nРэтчет можно затянуть: ${failOver} → ${currentMax} (обнови scripts/ub/baselines/).`);
}
