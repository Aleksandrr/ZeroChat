#!/usr/bin/env node
/**
 * mutation-summarize.mjs — сводка одного мутационного отчёта Stryker +
 * сверка с базлайном-рэтчетом (scripts/ub/baselines/mutation.json).
 *
 * Использование:
 *   node scripts/ub/mutation-summarize.mjs <report.json> <baseline.json> <target> <ratchetFlag>
 *
 * Рэтчет ведёт "covered score" = (killed+timeout)/(killed+timeout+survived)
 * по каждому файлу: может только расти. Файлы, отсутствующие в базлайне
 * (новые цели мутации), не проверяются, но выводятся.
 */
import { readFileSync } from 'node:fs';

const [reportPath, baselinePath, target, ratchetFlag] = process.argv.slice(2);
if (!reportPath || !baselinePath || !target) {
  console.error('usage: mutation-summarize.mjs <report.json> <baseline.json> <target> <ratchetFlag>');
  process.exit(1);
}

const report = JSON.parse(readFileSync(reportPath, 'utf8'));
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const base = baseline.targets?.[target]?.files ?? {};
const checkRatchet = ratchetFlag === '1';

let tK = 0, tS = 0, tN = 0, tT = 0;
const rows = [];
let ratchetBroken = false;

for (const [path, fileReport] of Object.entries(report.files)) {
  const mutants = Object.values(fileReport.mutants);
  const k = mutants.filter((m) => m.status === 'Killed').length;
  const s = mutants.filter((m) => m.status === 'Survived').length;
  const n = mutants.filter((m) => m.status === 'NoCoverage').length;
  const t = mutants.filter((m) => m.status === 'Timeout').length;
  tK += k; tS += s; tN += n; tT += t;

  const covered = k + t + s;
  const coveredScore = covered ? ((k + t) / covered) * 100 : 0;
  const baseScore = base[path];
  // Допуск 0.05 — базлайн хранит округлённые до 0.1 значения
  const below = baseScore !== undefined && coveredScore + 0.05 + 1e-9 < baseScore;
  const flag = baseScore === undefined
    ? ' (нет в базлайне)'
    : below
      ? `  ⬇ НИЖЕ БАЗЛАЙНА ${baseScore}%`
      : '';
  if (checkRatchet && below) ratchetBroken = true;
  rows.push({ path, coveredScore, baseScore, k, s, n, t, flag });
}

rows.sort((a, b) => a.coveredScore - b.coveredScore);
console.log(`\n[${target}]`);
for (const r of rows) {
  const score = r.coveredScore.toFixed(1).padStart(5);
  console.log(`  ${score}%  killed ${String(r.k).padStart(3)}  survived ${String(r.s).padStart(3)}  nocov ${String(r.n).padStart(3)}  ${r.path}${r.flag}`);
}
const total = tK + tS + tN + tT;
console.log(`  TOTAL: ${total} mutants · killed ${tK} · survived ${tS} · nocov ${tN} · covered score ${total ? (((tK + tT) / (tK + tT + tS)) * 100).toFixed(1) : 0}%`);

if (ratchetBroken) {
  console.error(`  ГЕЙТ КРАСНЫЙ: [${target}] covered score ниже базлайна в отдельных файлах`);
  process.exit(1);
}
