const form = document.querySelector('#training-study');
const status = document.querySelector('#training-status');

const sections = [
  ['source', 'Rule or field reference'],
  ['first', 'First run'],
  ['second', 'Second run'],
  ['cycle', 'Match cycle and fallback'],
  ['capability', 'Provisional requirement'],
  ['experiment', 'First experiment'],
];

form.addEventListener('submit', event => {
  event.preventDefault();
  const fields = new FormData(form);
  const missing = sections.find(([name]) => !fields.get(name).trim());
  if (missing) {
    status.textContent = 'Complete ' + missing[1].toLowerCase() + ' before downloading.';
    form.elements.namedItem(missing[0]).focus();
    return;
  }
  const mode = form.dataset.mode === 'practice' ? 'Invented practice field' : 'Team field';
  const body = sections.map(([name, title]) => '## ' + title + '\n\n' + fields.get(name).trim());
  const text = ['# Robot design study', 'Student draft · ' + mode, ...body].join('\n\n') + '\n';
  const url = URL.createObjectURL(new Blob([text], {type: 'text/markdown;charset=utf-8'}));
  const download = document.createElement('a');
  download.href = url;
  download.download = 'robot-design-study.md';
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  status.textContent = 'Study requested. Check your browser downloads.';
});
