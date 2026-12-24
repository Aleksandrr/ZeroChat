#!/usr/bin/env node
// =============================================================================
// coverage-worst.mjs — «cover the uncovered» (ub-mode / mutator-направление):
// из coverage-summary.json (vitest --coverage.reporter=json-summary) собирает
// худшие по строкам исходники. Отчётный инструмент: направляет следующие
// тесты, не является гейтом сам по себе (гейт — рост дыр против базлайна
// проверяется по тем же файлам в отчёте итерации).
//
// Использование: node scripts/ub/coverage-worst.mjs frontend/coverage backend/coverage
// =============================================================================
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const dirs = process.argv.slice(2);
const rows = [];

for (const dir of dirs) {
  const summary = path.join(dir, 'coverage-summary.json');
  if (!existsSync(summary)) {
    console.error(`нет ${summary} — прогони vitest --coverage`);
    continue;
  }
  const data = JSON.parse(readFileSync(summary, 'utf8'));
  for (const [file, cov] of Object.entries(data)) {
    if (file === 'total') continue;
    const lines = cov.lines || cov.statements;
    if (!lines || lines.total === 0) continue;
    // ключи — абсолютные пути; показываем относительно корня репо
    const rel = path.isAbsolute(file) ? path.relative(process.cwd(), file) : file;
    rows.push({ file: rel, pct: lines.pct, missed: lines.total - lines.covered });
  }
}

rows.sort((a, b) => a.pct - b.pct);
const worst = rows.filter((r) => r.pct < 70).slice(0, 25);
console.log(`Файлов с покрытием строк: ${rows.length}; ниже 70% — ${worst.length}`);
for (const r of worst) {
  console.log(`  ${String(r.pct).padStart(5)}%  (${String(r.missed).padStart(4)} непокрыто)  ${r.file}`);
}
if (worst.length === 0) console.log('  — дыр ниже 70% нет');
