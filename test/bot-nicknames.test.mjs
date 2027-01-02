/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  BOT_NICKNAMES_SCHEMA,
  compileConceptBot,
  normalizeBotNickname,
  validateConceptBot,
} from '../scripts/concept-bot.mjs';
import {
  computeCheckpointDelta,
  writeArchetypeApproval,
  writeCandidatePool,
  writeMotionNarratives,
  writeMotionScope,
} from '../scripts/kickoff-checkpoints.mjs';
import {writeRoleSelection} from '../scripts/role-select.mjs';
import {createKickoffLiveHandler} from '../scripts/kickoff-live-api.mjs';
import {loadKickoffCheckpoints} from '../scripts/kickoff-storyboard.mjs';
import {renderConceptShowcaseHtml} from '../scripts/concept-showcase.mjs';
import {buildProjectHub} from '../scripts/project-hub.mjs';

function makeTempDir(t, prefix = 'bot-nicknames-') {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function loadSampleConcept(over = {}) {
  const base = JSON.parse(readFileSync(new URL('../examples/concept-bots/front-intake-placer.json', import.meta.url), 'utf8'));
  return {...base, ...over};
}

function invokeHandler(handler, method, urlPath, {body = null, origin = null} = {}) {
  return new Promise((resolve, reject) => {
    const raw = body !== null ? JSON.stringify(body) : '';
    const req = Readable.from(raw ? [Buffer.from(raw, 'utf8')] : []);
    req.method = method;
    req.url = urlPath;
    req.headers = {
      host: '127.0.0.1:8999',
      ...(raw ? {'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw))} : {}),
      ...(origin ? {origin} : {}),
    };
    const res = {
      statusCode: 200,
      headers: {},
      body: '',
      writeHead(code, hdrs = {}) {
        this.statusCode = code;
        this.headers = {...hdrs};
      },
      setHeader(k, v) {
        this.headers[k] = v;
      },
      end(chunk = '') {
        this.body += String(chunk);
        let json = null;
        try { json = JSON.parse(this.body); } catch { /* ignore */ }
        resolve({status: this.statusCode, headers: this.headers, text: this.body, json});
      },
    };
    handler.handleRequest(req, res, urlPath).catch(reject);
  });
}

function buildApprovedKickoffTree(root) {
  const kickoffDir = path.join(root, 'kickoff');
  const botsDir = path.join(kickoffDir, 'bots');
  const behDir = path.join(kickoffDir, 'behaviors');
  const conceptsDir = path.join(kickoffDir, 'concepts');
  mkdirSync(botsDir, {recursive: true});
  mkdirSync(behDir, {recursive: true});
  mkdirSync(conceptsDir, {recursive: true});

  const conceptDoc = loadSampleConcept({id: 'bot-alpha', name: 'Alpha Concept', nickname: 'Draft Name'});
  const conceptFile = path.join(conceptsDir, 'bot-alpha.json');
  writeFileSync(conceptFile, JSON.stringify(conceptDoc, null, 2) + '\n', 'utf8');
  const botFile = path.join(botsDir, 'ref-bot.json');
  writeFileSync(botFile, JSON.stringify(conceptDoc, null, 2) + '\n', 'utf8');
  const behFile = path.join(behDir, 'cycle.json');
  writeFileSync(behFile, JSON.stringify({schema: 'agent-frc/role-policy@1', id: 'cycle', steps: []}, null, 2) + '\n', 'utf8');

  const catalogFile = path.join(kickoffDir, 'motions-catalog.json');
  writeFileSync(catalogFile, JSON.stringify({
    schema: 'agent-frc/kickoff-motions-catalog@1',
    season: '9999',
    motions: [{id: 'score-a', title: 'Score A', kind: 'scoring', points: 2}],
  }, null, 2) + '\n', 'utf8');

  const scopeOut = writeMotionScope({
    outPath: path.join(kickoffDir, 'motion-scope.json'),
    catalogFile,
    actorKind: 'students',
    who: 'Strategy Pod',
    rationale: 'Synthetic scope.',
    decisions: [{motionId: 'score-a', disposition: 'analyze', reason: 'Core scoring loop.'}],
  });

  const narOut = writeMotionNarratives({
    outPath: path.join(kickoffDir, 'motion-narratives.json'),
    motionScopeFile: scopeOut.outPath,
    studies: [{
      motionId: 'score-a',
      title: 'Score A',
      curves: [{
        id: 'speed-curve',
        pointer: '/drive/topSpeed/value',
        unit: 'm/s',
        mode: 'kinematic',
        points: [
          {value: 2.0, meanPts: 10, sePts: 0.5},
          {value: 3.5, meanPts: 22, sePts: 0.5},
          {value: 5.0, meanPts: 24, sePts: 0.5},
        ],
      }],
      narrative: {
        summary: 'Synthetic speed curve.',
        diminishingReturns: [{
          curveId: 'speed-curve',
          pointer: '/drive/topSpeed/value',
          thresholdValue: 3.5,
          unit: 'm/s',
          takeaway: 'Gains flatten above 3.5 m/s.',
        }],
        archetypeImplications: 'Keep speed near the knee.',
      },
    }],
  });

  const archOut = writeArchetypeApproval({
    outPath: path.join(kickoffDir, 'archetype-approval.json'),
    motionScopeFile: scopeOut.outPath,
    motionNarrativesFile: narOut.outPath,
    actorKind: 'students',
    who: 'Strategy Pod',
    rationale: 'Synthetic archetypes.',
    archetypes: [{
      id: 'arch-1',
      name: 'Alpha Archetype',
      bot: botFile,
      behavior: behFile,
      driverTier: 'veteran',
      roleSummary: 'Fast cycler.',
    }],
  });

  const evFile = path.join(kickoffDir, 'meta-evidence.json');
  writeFileSync(evFile, JSON.stringify({schema: 'agent-frc/meta-matrix@1', summary: 'synthetic'}) + '\n', 'utf8');
  const roleOut = writeRoleSelection({
    outPath: path.join(kickoffDir, 'role-selection.json'),
    archetypeApprovalFile: archOut.outPath,
    actorKind: 'students',
    who: 'Strategy Pod',
    role: 'cycler',
    rationale: 'Top expected value.',
    evidenceFiles: [evFile],
  });

  writeCandidatePool({
    outPath: path.join(kickoffDir, 'candidate-pool.json'),
    roleSelectionFile: roleOut.outPath,
    actorKind: 'students',
    who: 'Strategy Pod',
    rationale: 'Synthetic pool.',
    candidates: [{
      id: 'bot-alpha',
      name: 'Alpha Concept',
      concept: conceptFile,
      behavior: behFile,
      betsOn: 'Cycle speed',
      givesUp: 'Mass margin',
    }],
  });

  return {kickoffDir, conceptFile};
}

test('concept-bot accepts optional nickname <= 60 chars, strips control chars, and rejects invalid nicknames', () => {
  // Failure caught: rejecting valid nicknames, keeping control chars, accepting > 60 chars, or changing digests of nickname-free concepts.
  const plain = loadSampleConcept();
  const cPlain = compileConceptBot(plain);
  assert.equal(cPlain.concept.nickname, undefined);

  const withNick = loadSampleConcept({nickname: '  Iron\u0000\nGoose  '});
  validateConceptBot(withNick);
  assert.equal(compileConceptBot(withNick).concept.nickname, 'Iron Goose');
  assert.equal(normalizeBotNickname('a'.repeat(60)), 'a'.repeat(60));

  assert.throws(() => validateConceptBot(loadSampleConcept({nickname: 'a'.repeat(61)})), /60 characters/);
  assert.throws(() => validateConceptBot(loadSampleConcept({nickname: 123})), /must be a string/);
});

test('POST /__kickoff/nicknames persists LF JSON, refreshes static HTML, enforces CSRF/validation, and keeps CP1-CP4 status --diff clean', async t => {
  // Failure caught: nickname edits mutating SHA-256-pinned checkpoint files, failing CSRF/input checks, or failing to persist in HTML & JSON.
  const root = makeTempDir(t);
  const {kickoffDir} = buildApprovedKickoffTree(root);
  const docsConcept = path.join(root, 'docs', 'concept');
  mkdirSync(docsConcept, {recursive: true});

  const pinnedFiles = ['motion-scope.json', 'motion-narratives.json', 'archetype-approval.json', 'role-selection.json', 'candidate-pool.json', 'concepts/bot-alpha.json'];
  const beforeBytes = Object.fromEntries(pinnedFiles.map(f => [f, readFileSync(path.join(kickoffDir, f), 'utf8')]));

  const initialState = loadKickoffCheckpoints({kickoffDir});
  assert.equal(initialState.nicknames['bot-alpha'], 'Draft Name');

  writeFileSync(path.join(kickoffDir, 'concept-selection.json'), JSON.stringify({selected: 'bot-alpha', status: 'approved'}, null, 2) + '\n', 'utf8');

  const conceptHtml = renderConceptShowcaseHtml({
    seasonLabel: 'Synthetic Season',
    kickoffState: initialState,
    candidates: [{id: 'bot-alpha', name: 'Alpha Concept', rank: 1, meanMargin: 8, worstMargin: 4}],
    selection: {selected: 'bot-alpha', status: 'approved'},
    runs: [],
  });
  const conceptIndexPath = path.join(docsConcept, 'index.html');
  writeFileSync(conceptIndexPath, conceptHtml, 'utf8');

  const hub = buildProjectHub({projectRoot: root, siteDir: path.join(root, 'docs')});
  assert.ok(existsSync(hub.indexPath));

  const handler = createKickoffLiveHandler({rootDir: docsConcept, kickoffDir});

  // Failing controls: CSRF, bad ID, overlong, non-string
  const csrf = await invokeHandler(handler, 'POST', '/__kickoff/nicknames', {
    body: {id: 'bot-alpha', nickname: 'Bad'},
    origin: 'https://evil.invalid',
  });
  assert.equal(csrf.status, 403);

  const sameOrigin = 'http://127.0.0.1:8999';
  const badId = await invokeHandler(handler, 'POST', '/__kickoff/nicknames', {
    body: {id: '../escape', nickname: 'Bad'},
    origin: sameOrigin,
  });
  assert.ok([400, 403].includes(badId.status), `expected 400 or 403 for badId, got ${badId.status}: ${badId.text}`);

  const tooLong = await invokeHandler(handler, 'POST', '/__kickoff/nicknames', {
    body: {id: 'bot-alpha', nickname: 'x'.repeat(61)},
    origin: sameOrigin,
  });
  assert.equal(tooLong.status, 400);

  const badType = await invokeHandler(handler, 'POST', '/__kickoff/nicknames', {
    body: {id: 'bot-alpha', nickname: 42},
    origin: sameOrigin,
  });
  assert.equal(badType.status, 400);

  // Valid save with control chars stripped
  const saved = await invokeHandler(handler, 'POST', '/__kickoff/nicknames', {
    body: {id: 'bot-alpha', nickname: '  Comet\x07\tRunner  '},
    origin: 'http://127.0.0.1:8999',
  });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.nicknames['bot-alpha'], 'Comet Runner');

  const nickRaw = readFileSync(path.join(kickoffDir, 'bot-nicknames.json'), 'utf8');
  assert.ok(!nickRaw.includes('\r'), 'bot-nicknames.json must use LF line endings');
  const nickDoc = JSON.parse(nickRaw);
  assert.equal(nickDoc.schema, BOT_NICKNAMES_SCHEMA);
  assert.equal(nickDoc.nicknames['bot-alpha'], 'Comet Runner');

  // Static HTML in BOTH concept showcase and project hub refreshed
  assert.match(readFileSync(conceptIndexPath, 'utf8'), /data-bot-nickname="bot-alpha" data-nickname-value="Comet Runner">“Comet Runner”<\/span>/);
  assert.match(readFileSync(hub.indexPath, 'utf8'), /data-bot-nickname="bot-alpha" data-nickname-value="Comet Runner">“Comet Runner”<\/span>/);

  // GET /__kickoff/state exposes nicknames
  const stateRes = await invokeHandler(handler, 'GET', '/__kickoff/state');
  assert.equal(stateRes.status, 200);
  assert.equal(stateRes.json.nicknames['bot-alpha'], 'Comet Runner');

  // Zero pinned files mutated, and checkpoint status --diff stays clean!
  for (const f of pinnedFiles) {
    assert.equal(readFileSync(path.join(kickoffDir, f), 'utf8'), beforeBytes[f], `pinned file ${f} must not be mutated`);
  }
  const delta = computeCheckpointDelta({dir: kickoffDir});
  assert.equal(delta.status, 'clean', JSON.stringify(delta));

  // Clear nickname removes override from bot-nicknames.json and falls back to concept.nickname
  const cleared = await invokeHandler(handler, 'POST', '/__kickoff/nicknames', {
    body: {id: 'bot-alpha', nickname: ''},
    origin: sameOrigin,
  });
  assert.equal(cleared.status, 200);
  const afterClear = JSON.parse(readFileSync(path.join(kickoffDir, 'bot-nicknames.json'), 'utf8'));
  assert.equal(afterClear.nicknames['bot-alpha'], undefined);
  assert.equal(cleared.json.nicknames['bot-alpha'], 'Draft Name');
});
