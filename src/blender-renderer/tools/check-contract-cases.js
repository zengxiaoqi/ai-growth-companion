#!/usr/bin/env node
/**
 * Runs the shared job-contract corpus through the worker's zod schema.
 *
 *   npm run build && node tools/check-contract-cases.js
 *
 * Python (`tools/check_contract_cases.py`) and the backend
 * (`blender-registry.spec.ts`) run the same corpus; all three must agree on
 * every verdict. Message wording is intentionally not compared.
 */
const fs = require('fs');
const path = require('path');

const { renderJobSchema, formatIssues } = require('../dist/job-schema.js');

const corpusPath = path.join(__dirname, '..', 'test', 'fixtures', 'contract-cases.json');
const corpus = JSON.parse(fs.readFileSync(corpusPath, 'utf8'));
if (!Array.isArray(corpus.cases) || corpus.cases.length === 0) {
  console.error('contract-cases.json must declare a non-empty cases list');
  process.exit(1);
}

const failures = [];
for (const testCase of corpus.cases) {
  const parsed = renderJobSchema.safeParse(testCase.job);
  const valid = parsed.success;
  if (valid !== testCase.expectValid) {
    failures.push({
      name: testCase.name,
      expectValid: testCase.expectValid,
      actual: valid,
      errors: parsed.success ? [] : formatIssues(parsed.error),
    });
  }
}

console.log(JSON.stringify({ validator: 'worker', cases: corpus.cases.length, failures }, null, 2));
process.exit(failures.length === 0 ? 0 : 1);
