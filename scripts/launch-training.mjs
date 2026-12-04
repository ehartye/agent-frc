import {execFile} from 'node:child_process';
import {copyFile, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs, promisify} from 'node:util';
import {buildLab, validateProfile} from './kickoff.mjs';
import {copyWorkflowTheme, framePage} from './workflow-frame.mjs';

const template = filename => new URL('../templates/training/' + filename, import.meta.url);
const trainingProfile = new URL('../examples/kickoff/training-field.json', import.meta.url);
const usage = 'Usage: node scripts/launch-training.mjs [--profile REVIEWED_PROFILE.json] [--no-open]';

export async function writeTraining(output, {practice = true, local = false} = {}) {
  const body = await readFile(template('content.html'), 'utf8');
  const content = body.replace('<!-- practice visibility -->', practice ? '' : ' hidden')
    .replace('<!-- team visibility -->', practice ? ' hidden' : '')
    .replace('<!-- session type -->', practice ? 'Practice field' : 'Team field')
    .replace('<!-- session mode -->', practice ? 'practice' : 'team');
  const head = '<title>Student training · Agent FRC</title><link rel="stylesheet" href="training.css">' +
    '<script defer src="training.js"></script>';
  const page = framePage('training.html', head, content, {local});
  await Promise.all([
    writeFile(path.join(output, 'training.html'), page, {flag: 'wx'}),
    ...['training.css', 'training.js'].map(file => copyFile(template(file), path.join(output, file))),
  ]);
}

async function openBrowser(entry, url) {
  const run = promisify(execFile);
  if (process.platform === 'win32') {
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Start-Process -ErrorAction Stop -FilePath $env:AGENT_FRC_TRAINING_ENTRY'], {
      env: {...process.env, AGENT_FRC_TRAINING_ENTRY: entry}, timeout: 10000, windowsHide: true,
    });
  } else {
    await run(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], {timeout: 10000});
  }
}

async function launch() {
  const {values} = parseArgs({options: {
    profile: {type: 'string'},
    'no-open': {type: 'boolean'},
    help: {type: 'boolean'},
  }});
  if (values.help) {
    console.log(usage);
    return;
  }
  const practice = values.profile === undefined;
  const profile = JSON.parse(await readFile(values.profile ?? trainingProfile, 'utf8'));
  // Validate the supplied profile before creating any launch files.
  validateProfile(profile);
  const output = await mkdtemp(path.join(tmpdir(), 'agent-frc-training-'));
  await Promise.all([
    buildLab(profile, path.join(output, 'field-lab.html')),
    copyWorkflowTheme(output),
    writeTraining(output, {practice, local: true}),
  ]);
  const entry = path.join(output, 'training.html');
  const url = pathToFileURL(entry).href;
  const result = {mode: practice ? 'practice' : 'team', entry, url, opened: false};
  if (!values['no-open']) {
    try {
      await openBrowser(entry, url);
      result.opened = true;
    } catch (error) {
      result.openError = String(error.message).split(/\r?\n/)[0];
    }
  }
  console.log(JSON.stringify(result));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  launch().catch(error => {
    console.error(error.message + '\n' + usage);
    process.exitCode = 1;
  });
}
