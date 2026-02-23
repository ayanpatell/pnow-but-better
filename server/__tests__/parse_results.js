// Parse jest JSON output and pretty-print failures
const fs = require('fs');
const path = require('path');
const raw = fs.readFileSync(path.join(__dirname, 'test_results.json'), 'utf8');
// The file might have extra "node.exe" output prefix — find the JSON start
const jsonStart = raw.indexOf('{');
const jsonEnd = raw.lastIndexOf('}');
const jsonStr = raw.slice(jsonStart, jsonEnd + 1);
const results = JSON.parse(jsonStr);

const suite = results.testResults[0];
const tests = suite.testResults;

const failed = tests.filter(t => t.status === 'failed');
const passed = tests.filter(t => t.status === 'passed');

console.log(`\n=======================================`);
console.log(`POKER ENGINE BACKTEST RESULTS`);
console.log(`=======================================`);
console.log(`Total: ${tests.length} | Passed: ${passed.length} | Failed: ${failed.length}`);
console.log(`\n--- FAILURES (${failed.length}) ---\n`);

failed.forEach((t, i) => {
    console.log(`[${i + 1}] FAIL: ${t.fullName}`);
    const msg = t.failureMessages[0] || '';
    // Print just the first meaningful error line (skip stack trace)
    const lines = msg.split('\n').filter(l => l.trim() && !l.includes('at ') && !l.includes('node_modules'));
    console.log('  ' + lines.slice(0, 5).join('\n  '));
    console.log('');
});

console.log(`\n--- PASSED (${passed.length}) ---\n`);
passed.forEach(t => console.log(`  ✓ ${t.fullName}`));
