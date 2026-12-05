import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {fieldLabUsage, launchFieldLab} from './launch-field-lab.mjs';

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  try {
    if(args.includes('--help')) console.log(fieldLabUsage);
    else if(args.some(arg=>['--profile','--model-output','--output'].includes(arg))) {
      throw Error('Choose a kernel season at Kickoff and run --scenario SCENARIO.json with the team’s physical assumptions.');
    } else await launchFieldLab(args);
  } catch (error) {
    console.error(error.message);
    process.exitCode=2;
  }
}
