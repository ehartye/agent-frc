// concept:check validates a concept-bot document and reports official native robot-limit findings.
// Prints a JSON report. Exits 0 when the concept is valid (even when a limit is exceeded) and 2 on invalid input.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { LABELS, compileConceptBot } from './concept-bot.mjs';
import { screenConceptLimits } from './concept-limit-screen.mjs';
import { resolveGameRuntime } from './game-runtime.mjs';

const usage = 'Usage: node "' + fileURLToPath(import.meta.url) + '" concept.json '+
  '(--season ID | --snapshot FILE.json) --kernel-revision SHA '+
  '[--game-runtime DIR] [--event ID] [--reading ID] [--claims FILE.json] [--coverage FILE.json]';

function countLabels(value, counts) {
  if (Array.isArray(value)) value.forEach(v => countLabels(v, counts));
  else if (value && typeof value === 'object') {
    if (LABELS.includes(value.label)) counts[value.label]++;
    Object.values(value).forEach(v => countLabels(v, counts));
  }
  return counts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if(process.argv.slice(2).some(a=>a==='--help'||a==='-h')) {
      console.log(usage);
      process.exitCode = 0;
    } else {
      if(process.argv.includes('--profile')) throw Error('Use the project’s installed kernel season and native Claims.');
      const {values, positionals}=parseArgs({allowPositionals:true,options:{
        help:{type:'boolean',short:'h'},
        season:{type:'string'},snapshot:{type:'string'},'kernel-revision':{type:'string'},
        'game-runtime':{type:'string'},event:{type:'string',multiple:true},reading:{type:'string'},
        claims:{type:'string'},coverage:{type:'string'}}});
      if(positionals.length!==1) throw Error(usage);
      const json = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, ''));
      const document=await json(positionals[0]);
      const revision=values['kernel-revision'];
      if((values.season===undefined)===(values.snapshot===undefined) || !/^[a-f0-9]{40}$/.test(revision))
          throw Error(usage);
      const {concept:{id:concept,digest}}=compileConceptBot(document);
      const labels=countLabels(document,Object.fromEntries(LABELS.map(label=>[label,0])));
      const runtime=resolveGameRuntime({root:values['game-runtime'],expectedRevision:revision});
      const selection=runtime.select({...values.snapshot?{snapshot:values.snapshot}:{season:values.season},events:values.event??[]});
      const edition=runtime.gameAnswers(selection).season.documents;
      const limits=screenConceptLimits(document,{runtime,selection,edition,reading:values.reading,
          root:process.cwd(),claimInput:values.claims,limitEvidence:values.coverage});
      console.log(JSON.stringify({valid:true,concept,digest,labels,limits},null,2));
    }
  } catch (error) {
    console.log(JSON.stringify({valid:false, error:error.message}, null, 2));
    console.error(error.message);
    process.exitCode = 2;
  }
}
