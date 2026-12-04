/**
 * Turns the experiment CSV files into the numbers and LaTeX tables used in the paper.
 *
 *   npx tsx scripts/experiments/analyze-results.ts <resultsDir>
 *
 * Reads verification_cases.csv, db_attack_cases.csv, latency_runs.csv and amoy_anchors.csv;
 * writes summary.json and table-*.tex next to them.
 *
 * Detection configurations, all derived from the flags of the same API response:
 *   (i)   SHA-256 only          accept iff c1
 *   (ii)  PAdES only            accept iff c6 = true (only defined for Df)
 *   (iii) on-chain evidence     accept iff c1..c5
 *   (iv)  full mechanism        accept iff verified (c1..c5, executor check, c6)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Row = Record<string, string>;

function readCsv(file: string): Row[] {
  const [header, ...lines] = readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const keys = header.split(',');
  return lines.map((line) => {
    const values: string[] = [];
    let current = '';
    let quoted = false;
    for (const char of line) {
      if (char === '"') quoted = !quoted;
      else if (char === ',' && !quoted) {
        values.push(current);
        current = '';
      } else current += char;
    }
    values.push(current);
    return Object.fromEntries(keys.map((key, i) => [key, values[i] ?? '']));
  });
}

const isTrue = (value: string) => value === 'true';
const accepted = {
  i: (row: Row) => isTrue(row.c1),
  ii: (row: Row) => (row.target === 'Ds' ? null : isTrue(row.c6)),
  iii: (row: Row) => ['c1', 'c2', 'c3', 'c4', 'c5'].every((key) => isTrue(row[key])),
  iv: (row: Row) => isTrue(row.verified),
};

function failedChecks(rows: Row[]): string {
  const keys = ['c1', 'c2', 'c3', 'c4', 'c5', 'executorTrusted', 'c6'];
  const label: Record<string, string> = { executorTrusted: "c_4'" };
  const failing = keys.filter((key) => rows.some((row) => row[key] === 'false'));
  return failing.length ? failing.map((key) => label[key] ?? `c_${key.slice(1)}`).join(', ') : '--';
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank))];
}

const vn = (value: number, digits = 0) =>
  value
    .toFixed(digits)
    .replace('.', '{,}')
    .replace(/\B(?=(\d{3})+(?!\d))/g, '\\,');

function main() {
  const dir = process.argv[2] ?? 'D:/ContractHub_Overleaf/results';
  const cases = readCsv(join(dir, 'verification_cases.csv'));
  const db = readCsv(join(dir, 'db_attack_cases.csv'));
  const latency = readCsv(join(dir, 'latency_runs.csv'));
  const anchors = readCsv(join(dir, 'amoy_anchors.csv'));
  const summary: Record<string, unknown> = {};

  // ---------------------------------------------------------------- detection matrix
  type Group = { key: string; label: string; rows: Row[]; tampered: boolean };
  const groups: Group[] = [];
  const typeLabels: Record<string, string> = {
    T0: 'bản gốc',
    T1: 'sửa 1 byte đã ký',
    T2: 'cập nhật sau chữ ký cuối',
    T3: 'lùi về $D^{(k-1)}$',
    T4: 'sửa, ký lại bằng CA nội bộ',
    T5: 'tệp của hợp đồng khác',
  };
  const sourceLabels: Record<string, string> = {
    T0: 'bản gốc',
    T1: 'sửa điều khoản 1',
    T5: 'tệp của hợp đồng khác',
    T6: 'lưu lại bằng pdf-lib',
  };
  for (const type of ['T0', 'T1', 'T2', 'T3', 'T4', 'T5']) {
    groups.push({
      key: `Df-${type}`,
      label: `$D_f$ ${type}: ${typeLabels[type]}`,
      rows: cases.filter((row) => row.target === 'Df' && row.type === type),
      tampered: type !== 'T0',
    });
  }
  for (const type of ['T0', 'T1', 'T5', 'T6']) {
    groups.push({
      key: `Ds-${type}`,
      label: `$D_s$ ${type}: ${sourceLabels[type]}`,
      rows: cases.filter((row) => row.target === 'Ds' && row.type === type),
      tampered: type !== 'T0',
    });
  }
  const dbLabels: Record<string, string> = {
    D1: 'D1: T4 + sửa $H_{\\mathrm{stored}}$',
    D2: "D2: D1 + sửa $L,\\pi,R$, tx; $R'$ từ ví lạ",
    D3: "D3: như D2, $R'$ từ ví dịch vụ",
  };
  for (const scenario of ['D1', 'D2', 'D3']) {
    groups.push({
      key: scenario,
      label: dbLabels[scenario],
      rows: db.filter((row) => row.scenario === scenario && row.upload === 'T4').map((row) => ({ ...row, target: 'Df' })),
      tampered: true,
    });
  }

  const matrix = groups
    .filter((group) => group.rows.length > 0)
    .map((group) => {
      const n = group.rows.length;
      const rate = (config: keyof typeof accepted) => {
        const values = group.rows.map(accepted[config]);
        if (values.every((value) => value === null)) return null;
        const hits = values.filter((value) => (group.tampered ? value === false : value === true)).length;
        return { hits, n };
      };
      return {
        key: group.key,
        label: group.label,
        n,
        tampered: group.tampered,
        failed: failedChecks(group.rows),
        statuses: [...new Set(group.rows.map((row) => row.blockchainStatus))].join(' '),
        i: rate('i'),
        ii: rate('ii'),
        iii: rate('iii'),
        iv: rate('iv'),
        indep: group.rows.some((row) => row.indepAnchored !== undefined && row.indepAnchored !== '')
          ? group.rows.filter((row) => row.indepAnchored === 'true' && row.indepSignaturesValid === 'true').length
          : null,
      };
    });
  summary.matrix = matrix;

  const cell = (value: { hits: number; n: number } | null) =>
    value === null ? 'n/a' : value.hits === value.n ? `${value.hits}/${value.n}` : `\\textbf{${value.hits}/${value.n}}`;
  const tableRows = matrix.map(
    (row) =>
      `${row.label} & ${row.n} & $${row.failed}$ & ${cell(row.i)} & ${cell(row.ii)} & ${cell(row.iii)} & ${cell(row.iv)} \\\\`,
  );
  writeFileSync(join(dir, 'table-detection.tex'), tableRows.join('\n') + '\n');

  // ---------------------------------------------------------------- latency
  const sizeNames: Record<string, string> = { S: '1--2 trang', M: '10 trang', L: '30 trang' };
  const latencyRows = ['S', 'M', 'L'].map((size) => {
    const rows = latency.filter((row) => row.size === size);
    const total = rows.map((row) => Number(row.totalMs));
    const hash = rows.map((row) => Number(row.hashMs));
    const pades = rows.map((row) => Number(row.padesMs));
    const rest = rows.map((row) => Number(row.restMs));
    const bytes = [...new Set(rows.map((row) => `${row.code}:${row.bytes}`))].map((v) => Number(v.split(':')[1]));
    return {
      size,
      label: sizeNames[size],
      documents: bytes.length,
      runs: rows.length,
      meanMb: bytes.reduce((a, b) => a + b, 0) / bytes.length / 1048576,
      minMb: Math.min(...bytes) / 1048576,
      maxMb: Math.max(...bytes) / 1048576,
      medianTotal: median(total),
      p95Total: percentile(total, 95),
      medianHash: median(hash),
      medianPades: median(pades),
      medianRest: median(rest),
      allVerified: rows.every((row) => row.verified === 'true'),
    };
  });
  summary.latency = latencyRows;
  writeFileSync(
    join(dir, 'table-latency.tex'),
    latencyRows
      .map(
        (row) =>
          `${row.label} & ${row.documents} & ${vn(row.minMb, 2)}--${vn(row.maxMb, 2)} & ${vn(row.medianTotal)} & ${vn(row.p95Total)} & ${vn(row.medianHash, 1)} & ${vn(row.medianPades)} & ${vn(row.medianRest)} \\\\`,
      )
      .join('\n') + '\n',
  );

  // ---------------------------------------------------------------- Amoy anchors
  const system = anchors.filter((row) => row.serviceWallet === 'true' && row.inDatabase === 'true');
  const gas = system.map((row) => Number(row.gasUsed));
  const price = system.map((row) => Number(row.gasPriceGwei));
  const fee = system.map((row) => Number(row.feePol));
  const first = anchors.find((row) => row.batchId === '1');
  summary.amoy = {
    totalOnChain: anchors.length,
    systemAnchors: system.length,
    notInDatabase: anchors.filter((row) => row.inDatabase !== 'true').map((row) => ({ batchId: row.batchId, executor: row.executor, serviceWallet: row.serviceWallet })),
    gasDistinct: [...new Set(gas)].sort((a, b) => a - b),
    gasMean: gas.reduce((a, b) => a + b, 0) / gas.length,
    firstBatchGas: first?.gasUsed,
    gasPriceMin: Math.min(...price),
    gasPriceMax: Math.max(...price),
    gasPriceMedian: median(price),
    feeMin: Math.min(...fee),
    feeMax: Math.max(...fee),
    feeMean: fee.reduce((a, b) => a + b, 0) / fee.length,
    feeTotal: fee.reduce((a, b) => a + b, 0),
    period: [system[0]?.blockTime, system.at(-1)?.blockTime],
    experimentAnchors: system.filter((row) => row.codes.startsWith('EXP-')).length,
  };

  // ---------------------------------------------------------------- dataset summary
  summary.dataset = {
    cases: cases.length,
    finalCases: cases.filter((row) => row.target === 'Df').length,
    sourceCases: cases.filter((row) => row.target === 'Ds').length,
    dbCases: db.filter((row) => row.scenario !== 'restored').length,
    falseAccepts: cases.filter((row) => row.type !== 'T0' && row.verified === 'true').map((row) => row.caseId),
    falseRejects: cases.filter((row) => row.type === 'T0' && row.verified !== 'true').map((row) => row.caseId),
    restoredAllVerified: db.filter((row) => row.scenario === 'restored').every((row) => row.verified === 'true'),
  };
  writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main();
