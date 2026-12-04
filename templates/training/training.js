const form = document.querySelector('#code-practice');
const table = form.querySelector('.training-results');
const rows = document.querySelector('#training-cases');
const status = form.querySelector('.training-status');
const implementations = {
  starter: request => Math.min(0.4, request),
  reverse: request => Math.max(-0.4, request),
  both: request => Math.max(-0.4, Math.min(0.4, request)),
};
const cases = [
  {request: 0.9, expected: 0.4},
  {request: -0.9, expected: -0.4},
  {request: 0.2, expected: 0.2},
];

form.addEventListener('submit', event => {
  event.preventDefault();
  const limit = implementations[new FormData(form).get('implementation')];
  let passed = 0;
  rows.replaceChildren(...cases.map(({request, expected}) => {
    const actual = limit(request);
    const match = actual === expected;
    if (match) passed += 1;
    const row = document.createElement('tr');
    for (const value of [request, expected, actual, match ? 'Pass' : 'Fail']) {
      const cell = row.insertCell();
      cell.textContent = value;
    }
    row.dataset.result = match ? 'pass' : 'fail';
    return row;
  }));
  table.hidden = false;
  status.textContent = passed + ' of ' + cases.length + ' cases pass.';
});
