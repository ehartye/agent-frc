/** One native Match and its capture. The motion driver reports observations and consumes replies before its next tick. */
export function createRefereeSession(referee, selection, modeledReading) {
  const match = referee.begin(selection);
  function release() {
    try { match.end(); } catch (error) {
      // The wrapper releases the match before reporting an empty stream.
      if (error.type!=='RefereeInputError' || !error.message.includes('has no snapshot')) throw error;
    }
  }
  if (typeof match.observationSchedule !== 'function') {
    release();
    throw Error('The prepared kernel has no native observation schedule. Run the game-model setup with --prepare-game-runtime.');
  }
  const schedule = match.observationSchedule();
  const {times, horizon, readings} = schedule;
  if (modeledReading !== undefined && !readings.some(row => row.reading === modeledReading)) {
    release();
    throw Error('Choose a modeled reading from the installed referee: ' + readings.map(row => row.reading ?? '(none)').join(', '));
  }

  const frames = [], replies = [], pending = [], states = new Map();
  const previous = {robots: new Map(), pieces: new Map()};
  let nextFixed = 0, last = -1, chosen = modeledReading ?? readings[0].reading, result;
  const stateKey = (state, holder) => JSON.stringify([state, holder]);

  function changedBodies(group, bodies) {
    const seen = previous[group];
    const changed = {};
    for (const [id, body] of Object.entries(bodies)) {
      const written = JSON.stringify(body);
      if (seen.get(id) !== written) changed[id] = body;
      seen.set(id, written);
    }
    for (const id of seen.keys()) {
      if (Object.hasOwn(bodies, id)) continue;
      if (group === 'robots') throw Error('The initial robot roster must remain present in field observations.');
      changed[id] = null;
      seen.delete(id);
    }
    return changed;
  }

  function report({t, robots, pieces, events, states: witnesses, settings}) {
    if (result || !Number.isFinite(t) || t <= last || t > horizon) throw Error('Observations must increase through the native observation horizon.');
    if (times[nextFixed] < t) throw Error('Missing native observation at ' + times[nextFixed] + ' s.');
    const fixed = times[nextFixed] === t;
    if (fixed) nextFixed++;
    const snapshot = {t};
    for (const [group, bodies] of Object.entries({robots, pieces})) {
      const changed = changedBodies(group, bodies);
      if (last < 0 || Object.keys(changed).length) snapshot[group] = changed;
    }
    if (events?.length) snapshot.events = events;
    if (witnesses?.length) snapshot.states = witnesses;
    if (settings && Object.keys(settings).length) snapshot.settings = settings;
    last = t;
    if (!fixed && Object.keys(snapshot).length === 1) return;
    const reply = match.step(snapshot);
    frames.push(structuredClone(snapshot));
    replies.push(reply);
    if (modeledReading === undefined && reply.readings.length > 1) {
      const first = JSON.stringify(reply.readings[0].changes);
      if (reply.readings.some(row => JSON.stringify(row.changes) !== first)) {
        throw Error('Referee readings diverged at ' + t + ' s. Choose an explicit modeled reading and restart: ' +
          readings.map(row => row.reading ?? '(none)').join(', '));
      }
    }
    const reading = reply.readings.find(row => row.reading === chosen);
    pending.push(...reading.changes);
    return reading;
  }

  function startTick() {
    for (const change of pending.splice(0)) {
      states.set(stateKey(change.state, change.holder), ['BEGIN', 'RESUME'].includes(change.change));
    }
  }

  function finish({partial=false}={}) {
    if (result) return result;
    if (!partial && nextFixed !== times.length) throw Error('Continue observation through the native horizon before ending the match.');
    if (partial) release();
    result = {modeledReading: chosen, conditionalReadings: readings.filter(row => row.reading !== chosen).map(row => row.reading),
      frames, replies, referee: partial ? null : match.end()};
    return result;
  }

  function close() {
    if (!result) {
      release();
      result = {};
    }
  }

  return {schedule, report, startTick, finish, close, get modeledReading() { return chosen; }, frames, replies,
    state: (id, holder) => states.get(stateKey(id, holder)) ?? false};
}
