/** A value's evidence is independent of mechanism grade and claim basis. */
export const kinds = ['observed', 'reported', 'command', 'estimate', 'unknown'];

export function checkEvidence(request) {
  if (Object.hasOwn(request, 'evidence') && !kinds.includes(request.evidence))
    throw Error('Choose one evidence kind (' + kinds.join('|') + ') or omit it for all values.');
}
