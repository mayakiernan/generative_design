// The judge's child-process entry: one operation on a build log, result written as JSON to a file. It never loads
// a design file (the builder, in its sandbox, does that). node --import tsx worker.ts <cmd> <args json> <result path>
import {writeFileSync} from 'node:fs';
import {judgeFinalize, judgeRender, judgeValidate} from './ops.js';

const [cmd, argsJson, resultPath] = process.argv.slice(2);
const args = JSON.parse(argsJson || '{}');
let result: unknown;
try {
  result = cmd === 'validate' ? await judgeValidate(args)
    : cmd === 'render' ? await judgeRender(args)
    : cmd === 'finalize' ? await judgeFinalize(args)
    : {ok: false, error: `unknown command ${cmd}`};
} catch (e) {
  result = {ok: false, error: e instanceof Error ? e.message : String(e)};
}
writeFileSync(resultPath, JSON.stringify(result));
process.exit(0);
