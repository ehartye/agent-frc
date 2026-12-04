import {copyFile, mkdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {themeFontFiles} from './theme-fonts.mjs';

const frame = await readFile(new URL('../templates/workflow-guide/frame.html', import.meta.url), 'utf8');
const repository = 'https://github.com/ehartye/agent-frc';
export const publicGuide = 'https://ehartye.github.io/agent-frc/';
const navigation = [
  ['index.html', 'Process'],
  ['training.html', 'Training'],
  ['field-lab.html', 'Field lab'],
  ['exercises.html', 'Exercises'],
  ['reference.html', 'Skills'],
];

export function framePage(filename, head, content, {classes = '', local = false} = {}) {
  const root = (path.posix.relative(path.posix.dirname(filename), '.') || '.') + '/';
  const href = target => (local && target !== 'training.html' && target !== 'field-lab.html' ? publicGuide : root) + target;
  const links = navigation.map(([target, label]) => '<a href="' + href(target) + '"' +
    (target === filename ? ' aria-current="page"' : '') + '>' + label + '</a>');
  links.push('<a href="' + repository + '">GitHub ↗</a>');
  const slots = {head, root, repository, home: href('index.html'), 'body attributes': classes ? ' class="' + classes + '"' : '',
    navigation: links.join(''), content};
  return frame.replace(/<!-- ([a-z ]+) -->/g, (_, key) => slots[key]);
}

export async function copyWorkflowTheme(output) {
  await copyFile(new URL('../templates/workflow-guide/site.css', import.meta.url), path.join(output, 'site.css'));
  const fonts = path.join(output, 'fonts');
  await mkdir(fonts);
  await Promise.all(themeFontFiles().map(({name, url}) => copyFile(url, path.join(fonts, name))));
}
