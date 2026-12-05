import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {launchNativeStrategy} from './strategy-native.mjs';
import {launchFieldLab} from './launch-field-lab.mjs';

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  try {
    if(args[0]==='--replay') await launchFieldLab(args);
    else if(args[0]==='--study') await launchNativeStrategy(args);
    else throw Error('Prepare native team scenarios for the selected kernel season, then run --study STUDY.json --out RESULTS.json.');
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
