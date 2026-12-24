#!/usr/bin/env node
/**
 * mutation-triage.mjs — сводка выживших мутантов из отчёта Stryker
 * (reports/mutation/mutation.json) для ручного триажа.
 *
 * Использование:
 *   node scripts/ub/mutation-triage.mjs <mutation.json> [--source-root <dir>] [--survived-only]
 *
 * Печатает по каждому файлу: счёт, затем выжившие мутанты (мутатор,
 * исходная строка → замена) компактно для решения «тест / эквивалентен /
 * мёртвый код». Исходные строки читаются из файла в репозитории
 * (--source-root, по умолчанию cwd), т.к. JSON Stryker их не несёт.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const file = args[0];
const rootIdx = args.indexOf('--source-root');
const root = rootIdx >= 0 ? args[rootIdx + 1] : process.cwd();
const survivedOnly = args.includes('--survived-only');

if (!file) {
  console.error('usage: node mutation-triage.mjs <mutation.json> [--source-root <dir>] [--survived-only]');
  process.exit(1);
}

const report = JSON.parse(readFileSync(file, 'utf8'));
const sourceCache = new Map();
const linesOf = (relPath) => {
  if (!sourceCache.has(relPath)) {
    try {
      sourceCache.set(relPath, readFileSync(resolve(root, relPath), 'utf8').split('\n'));
    } catch {
      sourceCache.set(relPath, null);
    }
  }
  return sourceCache.get(relPath);
};

let tK = 0, tS = 0, tN = 0, tT = 0, tE = 0;

for (const [path, fileReport] of Object.entries(report.files)) {
  const mutants = Object.values(fileReport.mutants);
  const killed = mutants.filter((m) => m.status === 'Killed').length;
  const survived = mutants.filter((m) => m.status === 'Survived');
  const noCov = mutants.filter((m) => m.status === 'NoCoverage').length;
  const timeout = mutants.filter((m) => m.status === 'Timeout').length;
  const errors = mutants.filter((m) => m.status === 'CompileError').length;
  tK += killed; tS += survived.length; tN += noCov; tT += timeout; tE += errors;

  if (survivedOnly && !survived.length) continue;

  const score = mutants.length ? ((killed + timeout) / mutants.length * 100).toFixed(1) : '—';
  const coveredScore = (killed + timeout + survived.length)
    ? ((killed + timeout) / (killed + timeout + survived.length) * 100).toFixed(1) : '—';
  console.log(`\n### ${path}  — score ${score}% (covered ${coveredScore}%)  killed ${killed} / survived ${survived.length} / nocov ${noCov} / timeout ${timeout} / err ${errors}`);

  const src = linesOf(path);
  for (const m of survived) {
    const { start, end } = m.location;
    const orig = src ? src.slice(start.line - 1, end.line).join('\n').trim() : '(источник недоступен)';
    const oneline = (s) => s.split('\n')[0];
    console.log(`   L${start.line}:${start.column}  [${m.mutatorName}]`);
    console.log(`     - ${oneline(orig)}`);
    if (m.replacement) console.log(`     + ${oneline(m.replacement)}`);
  }
}

const total = tK + tS + tN + tT + tE;
console.log(`\n=== TOTAL: ${total} mutants | killed ${tK} | survived ${tS} | nocov ${tN} | timeout ${tT} | errors ${tE} ===`);
console.log(`=== Mutation score (total): ${total ? ((tK + tT) / total * 100).toFixed(1) : 0}% ===`);
