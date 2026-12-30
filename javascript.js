#!/usr/bin/env node
// Module: import { loadRecords } from './tracker.mjs'
// CLI:    node tracker.mjs input.csv
import { readFile, writeFile, access } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIELDS = ['title', 'description', 'owner', 'category', 'status'];
const ALLOWED = {
  category: ['hardware', 'software', 'access', 'other'],
  status: ['new', 'in_review', 'approved', 'fulfilled', 'rejected'],
};

export class AppError extends Error {
  constructor(message, code = 'APP_ERROR', options) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}
export class ParseError extends AppError {
  constructor(message, line) { super(message, 'PARSE_ERROR'); this.line = line; }
}
export class ValidationError extends AppError {
  constructor(issues) {
    super(issues.map((i) => `${i.field}: ${i.issue}`).join('; '), 'VALIDATION_ERROR');
    this.issues = issues;
  }
}
export class SourceError extends AppError {
  constructor(message, cause) { super(message, 'SOURCE_ERROR', { cause }); }
}

function parseCSV(text) {
  const rows = [];
  let fields = [], field = '', quoted = false, closed = false, error = '';
  let start = 0, line = 1, startLine = 1;

  const endRow = (end) => {
    fields.push(field);
    const raw = text.slice(start, end);
    if (raw.trim() !== '') rows.push({ fields, raw, line: startLine, error });
    fields = []; field = ''; error = ''; closed = false;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') line++;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else field += c;
    } else if (c === ',') {
      fields.push(field); field = ''; closed = false;
    } else if (c === '\n' || c === '\r') {
      endRow(i);
      if (c === '\r' && text[i + 1] === '\n') { i++; line++; }
      start = i + 1; startLine = line;
    } else if (c === '"' && field === '' && !closed) {
      quoted = true;
    } else {
      if (c === '"' || closed) error = 'badly placed quote';
      field += c;
    }
  }
  if (quoted) error = 'quote never closed (check all lines from here on)';
  if (start < text.length) endRow(text.length);
  return rows;
}

// Header plus data rows. File-level problems throw; row-level ones stay on the row.
function readTable(text) {
  const [head, ...rows] = parseCSV(text.replace(/^\uFEFF/, ''));
  if (!head) throw new ParseError('The file is empty', 1);
  if (head.error) throw new ParseError(head.error, head.line);
  const header = head.fields.map((h) => h.trim().toLowerCase());
  const missing = FIELDS.filter((f) => !header.includes(f));
  if (missing.length) throw new ParseError(`Missing columns: ${missing.join(', ')}`, head.line);
  if (new Set(header).size !== header.length) throw new ParseError('Duplicate column name', head.line);
  // An unclosed quote swallows the rest of the file, so no partial result is safe.
  const open = rows.find((r) => r.error.startsWith('quote never closed'));
  if (open) throw new ParseError('Quote never closed', open.line);
  for (const row of rows) {
    if (!row.error && row.fields.length !== header.length) {
      row.error = `expected ${header.length} columns, got ${row.fields.length}`;
    }
  }
  return { head, header, rows };
}

const toObject = (header, row) => Object.fromEntries(header.map((h, i) => [h, row.fields[i]]));

export function parseRecords(text) {
  const { header, rows } = readTable(text);
  return rows.map((row) => {
    if (row.error) throw new ParseError(row.error, row.line);
    return toObject(header, row);
  });
}

export function validateRecord(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationError([{ field: 'record', issue: 'must be an object' }]);
  }
  const record = {};
  const issues = [];
  for (const field of FIELDS) {
    const value = typeof raw[field] === 'string' ? raw[field].trim() : '';
    if (!value) issues.push({ field, issue: 'is required and must be text' });
    else if (ALLOWED[field] && !ALLOWED[field].includes(value)) {
      issues.push({ field, issue: `must be one of ${ALLOWED[field].join(', ')}` });
    }
    record[field] = value;
  }
  if (issues.length) throw new ValidationError(issues);
  return record;
}

export function aggregateBy(records, key) {
  const counts = new Map();
  for (const r of records) counts.set(r[key], (counts.get(r[key]) ?? 0) + 1);
  return [...counts]
    .map(([k, count]) => ({ key: k, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

async function readSource(source, retries, timeoutMs) {
  let cause;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let timer;
    try {
      const text = await Promise.race([
        source(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs} ms`)), timeoutMs);
        }),
      ]);
      if (typeof text !== 'string') throw new TypeError('Source did not return text');
      return text;
    } catch (err) {
      cause = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new SourceError(`Source failed after ${retries + 1} attempt(s): ${cause?.message ?? cause}`, cause);
}

export async function loadRecords(source, { retries = 2, timeoutMs = 5000 } = {}) {
  const { header, rows } = readTable(await readSource(source, retries, timeoutMs));
  const records = [];
  const rejected = [];
  const seen = new Set();
  for (const row of rows) {
    try {
      if (row.error) throw new ValidationError([{ field: 'row', issue: row.error }]);
      const record = validateRecord(toObject(header, row));
      const key = JSON.stringify(row.fields.map((f) => f.trim()));
      if (seen.has(key)) throw new ValidationError([{ field: 'row', issue: 'duplicate row' }]);
      seen.add(key);
      records.push(record);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      rejected.push({ line: row.line, issues: err.issues });
    }
  }
  return { records, rejected };
}

const toCSV = (values) =>
  values.map((v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',');

async function main(input) {
  if (!input) throw new AppError('Usage: node tracker.mjs input.csv', 'USAGE');
  const text = await readFile(input, 'utf8');
  const { rejected } = await loadRecords(async () => text);
  const { head, rows } = readTable(text);
  const reasons = new Map(rejected.map((r) => [r.line, new ValidationError(r.issues).message]));

  const good = [head.raw];
  const bad = ['line,reason,original_row'];
  for (const row of rows) {
    if (reasons.has(row.line)) bad.push(toCSV([String(row.line), reasons.get(row.line), row.raw]));
    else good.push(row.raw);
  }

  const { dir, name } = path.parse(input);
  const outputs = [
    [path.join(dir, `${name}.good.csv`), good],
    [path.join(dir, `${name}.rejected.csv`), bad],
  ];
  for (const [file] of outputs) {
    if (await access(file).then(() => true, () => false)) {
      throw new AppError(`${file} already exists. Move or rename it first.`, 'EXISTS');
    }
  }
  for (const [file, lines] of outputs) await writeFile(file, lines.join('\n') + '\n', { flag: 'wx' });
  console.log(`Kept ${good.length - 1}, rejected ${bad.length - 1}.`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch((err) => { console.error(err.message); process.exitCode = 1; });
}