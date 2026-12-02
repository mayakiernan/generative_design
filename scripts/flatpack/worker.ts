// Child-process entry: runs one harness operation on a stool run and writes the result as JSON to a file, so the
// design file's own console output stays separate. node --import tsx worker.ts <cmd> <run> <args> <result>
import {writeFileSync} from 'node:fs';
import {opFinalize, opRender, opSize, opSuggest, opValidate} from './ops.js';
import {findRecord} from './record.js';

const [cmd, ref, argsJson, resultPath] = process.argv.slice(2);
const rec = findRecord(ref), args = JSON.parse(argsJson || '{}');
let result: unknown;
try {
  result = cmd === 'validate' ? await opValidate(rec)
    : cmd === 'size' ? await opSize(rec)
    : cmd === 'suggest' ? await opSuggest(rec)
    : cmd === 'render' ? await opRender(rec, args)
    : cmd === 'finalize' ? await opFinalize(rec, args)
    : {ok: false, error: `unknown command ${cmd}`};
} catch (e) {
  result = {ok: false, error: e instanceof Error ? e.message : String(e)};
}
writeFileSync(resultPath, JSON.stringify(result));
process.exit(0);
