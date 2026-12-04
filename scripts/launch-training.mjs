import {execFile} from 'node:child_process';
import {copyFile, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs, promisify} from 'node:util';
import {copyWorkflowTheme, framePage, repository} from './workflow-frame.mjs';

const template = filename => new URL('../templates/training/' + filename, import.meta.url);
const usage = 'Usage: node scripts/launch-training.mjs [--no-open]';

export async function writeTraining(output, {local = false} = {}) {
  const [body, source, test] = await Promise.all(['content.html', 'java/OutputLimit.java', 'java/OutputLimitTest.java']
    .map(file => readFile(template(file), 'utf8')));
  // File-origin browsers can download data URLs without fetching an adjacent file.
  const download = text => 'data:text/plain;charset=utf-8;base64,' + Buffer.from(text).toString('base64');
  const content = body.replace('<!-- starter code -->', () => source.trim().replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;'))
    .replace('<!-- implementation download -->', download(source))
    .replace('<!-- test download -->', download(test))
    .replace('<!-- robot-code reference -->', repository + '/blob/main/docs/robot-code.md');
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
    'no-open': {type: 'boolean'},
    help: {type: 'boolean'},
  }});
  if (values.help) {
    console.log(usage);
    return;
  }
  const output = await mkdtemp(path.join(tmpdir(), 'agent-frc-training-'));
  await Promise.all([
    copyWorkflowTheme(output),
    writeTraining(output, {local: true}),
  ]);
  const entry = path.join(output, 'training.html');
  const url = pathToFileURL(entry).href;
  const result = {lesson: 'robot-code', entry, url, opened: false};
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
