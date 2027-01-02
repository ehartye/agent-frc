/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  buildScrimmageFinalsScenario,
  linkFieldGlbInManifest,
  mergeShardedStudyResults,
  parseBotSpec,
  parseBranchSpec,
  parseMatchupToken,
  parseNicknameSpec,
  renderScrimmageShowcaseHtml,
  runConceptScrimmage,
  SCRIMMAGE_SCHEMA,
  selectShowdownMatchup,
  shardIntoBatches,
  toSafeSlug,
} from '../scripts/concept-scrimmage.mjs';
import {
  computeCheckpointDelta,
  writeArchetypeApproval,
  writeCandidatePool,
  writeMotionNarratives,
  writeMotionScope,
} from '../scripts/kickoff-checkpoints.mjs';
import {writeRoleSelection} from '../scripts/role-select.mjs';
import {buildProjectHub} from '../scripts/project-hub.mjs';
import {renderConceptShowcaseHtml} from '../scripts/concept-showcase.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = path.join(ROOT, 'scripts', 'concept-scrimmage.mjs');

function makeTempDir(t, prefix = 'concept-scrimmage-') {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function loadSampleConcept(over = {}) {
  const base = JSON.parse(readFileSync(path.join(ROOT, 'examples', 'concept-bots', 'front-intake-placer.json'), 'utf8'));
  return structuredClone({...base, ...over});
}

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  }).trim();
}

function writeJson(filePath, obj) {
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function createHostKickoffFixtures(root, {
  conceptId = 'starter-bot',
  topSpeedInS = 150,
  who = 'Host Team',
  withSelection = true,
  nicknames = null,
  conceptNickname = null,
  baselineControl = false,
} = {}) {
  const kickoff = path.join(root, 'kickoff');
  const botsDir = path.join(kickoff, 'bots');
  const behDir = path.join(kickoff, 'behaviors');
  const conceptsDir = path.join(kickoff, 'concepts');
  mkdirSync(botsDir, {recursive: true});
  mkdirSync(behDir, {recursive: true});
  mkdirSync(conceptsDir, {recursive: true});

  const conceptDoc = loadSampleConcept({
    id: conceptId,
    name: `Bot ${conceptId}`,
    ...(conceptNickname ? {nickname: conceptNickname} : {}),
  });
  conceptDoc.drive.topSpeed.value = topSpeedInS;

  const conceptFile = path.join(conceptsDir, `${conceptId}.json`);
  const refBotFile = path.join(botsDir, 'ref-bot.json');
  const behFile = path.join(behDir, 'cycle.json');
  writeJson(conceptFile, conceptDoc);
  writeJson(refBotFile, conceptDoc);
  writeJson(behFile, {schema: 'agent-frc/role-policy@1', id: 'cycle', steps: []});

  const catalogFile = path.join(kickoff, 'motions-catalog.json');
  writeJson(catalogFile, {
    schema: 'agent-frc/kickoff-motions-catalog@1',
    season: '9999',
    motions: [{id: 'score-a', title: 'Score A', kind: 'scoring', points: 2}],
  });

  const scopeOut = writeMotionScope({
    outPath: path.join(kickoff, 'motion-scope.json'),
    catalogFile,
    actorKind: 'students',
    who,
    rationale: 'Synthetic scope.',
    decisions: [{motionId: 'score-a', disposition: 'analyze', reason: 'Primary scoring action.'}],
  });

  const narOut = writeMotionNarratives({
    outPath: path.join(kickoff, 'motion-narratives.json'),
    motionScopeFile: scopeOut.outPath,
    studies: [{
      motionId: 'score-a',
      title: 'Score A',
      curves: [{
        id: 'speed-curve',
        pointer: '/drive/topSpeed/value',
        unit: 'in/s',
        mode: 'kinematic',
        points: [
          {value: 120, meanPts: 10, sePts: 0.5},
          {value: 150, meanPts: 14, sePts: 0.5},
          {value: 180, meanPts: 15, sePts: 0.5},
        ],
      }],
      narrative: {
        summary: 'Synthetic speed curve.',
        diminishingReturns: [{
          curveId: 'speed-curve',
          pointer: '/drive/topSpeed/value',
          thresholdValue: 150,
          unit: 'in/s',
          takeaway: 'Gains flatten above 150 in/s.',
        }],
        archetypeImplications: 'Keep speed near the knee.',
      },
    }],
  });

  const archOut = writeArchetypeApproval({
    outPath: path.join(kickoff, 'archetype-approval.json'),
    motionScopeFile: scopeOut.outPath,
    motionNarrativesFile: narOut.outPath,
    actorKind: 'students',
    who,
    rationale: 'Approved archetype.',
    archetypes: [{
      id: 'arch-scorer',
      name: 'Scorer Archetype',
      roleSummary: 'Synthetic scorer',
      bot: refBotFile,
      behavior: behFile,
      driverTier: 'veteran',
      headline: {},
    }],
  });

  const evFile = path.join(kickoff, 'meta-evidence.json');
  writeJson(evFile, {schema: 'agent-frc/meta-matrix@1', summary: 'synthetic'});
  const roleOut = writeRoleSelection({
    outPath: path.join(kickoff, 'role-selection.json'),
    archetypeApprovalFile: archOut.outPath,
    actorKind: 'students',
    who,
    role: 'cycle-scorer',
    rationale: 'Synthetic role selection.',
    evidenceFiles: [evFile],
  });

  const candidates = [];
  if (baselineControl) {
    const baseConcept = loadSampleConcept({id: 'baseline-bot', name: 'Baseline Control'});
    const baseFile = path.join(conceptsDir, 'baseline-bot.json');
    writeJson(baseFile, baseConcept);
    candidates.push({
      id: 'baseline-bot',
      name: 'Baseline Control',
      concept: baseFile,
      behavior: behFile,
      baselineControl: true,
      betsOn: 'Reference control',
      givesUp: 'Peak speed',
    });
  }
  candidates.push({
    id: conceptId,
    name: `Candidate ${conceptId}`,
    concept: conceptFile,
    behavior: behFile,
    betsOn: 'Cycle speed',
    givesUp: 'Complexity',
  });

  writeCandidatePool({
    outPath: path.join(kickoff, 'candidate-pool.json'),
    roleSelectionFile: roleOut.outPath,
    actorKind: 'students',
    who,
    rationale: 'Synthetic candidate pool.',
    candidates,
  });

  if (withSelection) {
    writeJson(path.join(kickoff, 'concept-selection.json'), {
      schema: 'agent-frc/concept-selection@1',
      status: 'approved',
      selected: conceptId,
      actor: {kind: 'students', who},
      basis: 'Selected for scrimmage fixture.',
    });
  } else {
    rmSync(path.join(kickoff, 'concept-selection.json'), {force: true});
  }

  if (nicknames) {
    writeJson(path.join(kickoff, 'bot-nicknames.json'), {
      schema: 'agent-frc/bot-nicknames@1',
      updatedAt: '2027-01-01T00:00:00.000Z',
      nicknames,
    });
  } else {
    rmSync(path.join(kickoff, 'bot-nicknames.json'), {force: true});
  }

  // Minimal synthetic scenario file on host
  writeJson(path.join(kickoff, 'scenario.json'), {
    id: 'synth-scrimmage',
    season: '9999',
    corridorGraph: {nodes: [], edges: []},
    robots: [
      {id: 'B1', alliance: 'BLUE', slot: 1, bot: 'concepts/' + conceptId + '.json', behavior: 'behaviors/cycle.json', startXY: [1, 1]},
      {id: 'B2', alliance: 'BLUE', slot: 2, bot: 'concepts/' + conceptId + '.json', behavior: 'behaviors/cycle.json', startXY: [1, 2]},
      {id: 'B3', alliance: 'BLUE', slot: 3, bot: 'concepts/' + conceptId + '.json', behavior: 'behaviors/cycle.json', startXY: [1, 3]},
      {id: 'R1', alliance: 'RED', slot: 1, bot: 'concepts/' + conceptId + '.json', behavior: 'behaviors/cycle.json', startXY: [5, 1]},
      {id: 'R2', alliance: 'RED', slot: 2, bot: 'concepts/' + conceptId + '.json', behavior: 'behaviors/cycle.json', startXY: [5, 2]},
      {id: 'R3', alliance: 'RED', slot: 3, bot: 'concepts/' + conceptId + '.json', behavior: 'behaviors/cycle.json', startXY: [5, 3]},
    ],
    stock: [],
    scoringTargets: {},
  });
}

function makeFakeTournamentRunner(scoreBySlug) {
  return async ({batch}) => {
    const cells = [];
    for (const entry of batch.entries) {
      const blueScore = scoreBySlug(entry);
      const redScore = 50;
      cells.push({
        role: entry.namespacedId,
        context: 'balanced',
        margin: blueScore - redScore,
        meanRp: blueScore > redScore ? 3 : 1,
        bonusRpRates: {'rp.bonus': blueScore >= 70 ? 1 : 0},
        awardMeans: {'award.cycle': blueScore},
        trials: [{seed: 1, score: {blue: blueScore, red: redScore}}],
      });
    }
    const ranking = batch.entries
      .map(e => {
        const margin = scoreBySlug(e) - 50;
        return {id: e.namespacedId, meanMargin: margin, worstMargin: margin};
      })
      .sort((a, b) => b.meanMargin - a.meanMargin || a.id.localeCompare(b.id))
      .map((r, i) => ({rank: i + 1, ...r}));
    return {
      status: 'ok',
      results: {
        schema: 'agent-frc/concept-results@1',
        contexts: [{id: 'balanced'}],
        ranking,
        comparison: {cells},
      },
    };
  };
}

test('spec parsers handle branch labels, candidate IDs, Windows paths, nicknames, and matchups', () => {
  // Catches broken CLI spec parsing for Windows drive letters, branch:candidateId, and matchup tokens.
  assert.deepEqual(parseBranchSpec('Alpha=origin/pod-alpha:fast-bot'), {
    kind: 'branch',
    raw: 'Alpha=origin/pod-alpha:fast-bot',
    label: 'Alpha',
    ref: 'origin/pod-alpha',
    candidateId: 'fast-bot',
  });
  assert.deepEqual(parseBotSpec('LocalBot=C:\\work\\bot.json:C:\\work\\beh.json'), {
    kind: 'file',
    raw: 'LocalBot=C:\\work\\bot.json:C:\\work\\beh.json',
    label: 'LocalBot',
    conceptPath: 'C:\\work\\bot.json',
    behaviorPath: 'C:\\work\\beh.json',
  });
  assert.deepEqual(parseBotSpec('Solo=C:\\work\\bot.json'), {
    kind: 'file',
    raw: 'Solo=C:\\work\\bot.json',
    label: 'Solo',
    conceptPath: 'C:\\work\\bot.json',
    behaviorPath: null,
  });
  assert.deepEqual(parseNicknameSpec('pod-beta=  Turbo   Pusher  '), {
    key: 'pod-beta',
    nickname: 'Turbo Pusher',
  });
  assert.deepEqual(parseMatchupToken('blue=a,b,c;red=d,e,f'), {
    blue: ['a', 'b', 'c'],
    red: ['d', 'e', 'f'],
  });
  assert.equal(toSafeSlug('refs/heads/Pod Alpha/v2!'), 'pod-alpha-v2');
  // Failing controls
  assert.throws(() => parseBranchSpec(''), /Empty/);
  assert.throws(() => parseBotSpec('missing-equals.json'), /Invalid --bot/);
  assert.throws(() => parseMatchupToken('blue=a,b'), /exactly 3/);
});

test('multi-branch git scrimmage namespaces colliding IDs, applies bot-nicknames, falls back to CP3b, and leaves host checkpoints clean', async t => {
  // Catches ID collisions across branches sharing the same starter concept.id, missed nickname overlays,
  // broken CP3b workshop fallback, infeasible exclusion failures, and unintended host checkpoint mutation.
  const repo = makeTempDir(t, 'scr-git-');
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'core.autocrlf', 'false');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Scrimmage Test');

  // Host main branch (approved CP1-CP4)
  createHostKickoffFixtures(repo, {conceptId: 'starter-bot', topSpeedInS: 150, who: 'Host Squad', withSelection: true});
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'host main');

  // pod-alpha: CP4 selected, base starter-bot @ 155 in/s, concept.nickname fallback
  git(repo, 'checkout', '-b', 'pod-alpha', 'main');
  createHostKickoffFixtures(repo, {conceptId: 'starter-bot', topSpeedInS: 155, who: 'Alpha Pod', withSelection: true, conceptNickname: 'Alpha Cruiser'});
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'pod-alpha cp4');

  // pod-beta: CP4 selected, EXACT SAME base concept.id ("starter-bot"), speed 195 in/s + bot-nicknames.json override
  git(repo, 'checkout', '-b', 'pod-beta', 'main');
  createHostKickoffFixtures(repo, {
    conceptId: 'starter-bot',
    topSpeedInS: 195,
    who: 'Beta Pod',
    withSelection: true,
    conceptNickname: 'Old Draft Nick',
    nicknames: {'starter-bot': 'Lightning Bolt'},
  });
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'pod-beta cp4');

  // pod-gamma: CP3b only (NO concept-selection.json!), with baselineControl skipped in favor of real candidate
  git(repo, 'checkout', '-b', 'pod-gamma', 'main');
  createHostKickoffFixtures(repo, {
    conceptId: 'starter-bot',
    topSpeedInS: 170,
    who: 'Gamma Pod',
    withSelection: false,
    baselineControl: true,
    nicknames: {'starter-bot': 'Gamma Wedge'},
  });
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'pod-gamma cp3b');

  // Return to main before running scrimmage
  git(repo, 'checkout', 'main');
  const beforeDelta = computeCheckpointDelta({dir: path.join(repo, 'kickoff')});
  assert.equal(beforeDelta.status, 'clean', `Fixture host checkpoints should start clean: ${JSON.stringify(beforeDelta)}`);

  // Stage a fake field-cache GLB so fieldGlb linking is exercised end-to-end
  const fieldHash = 'a'.repeat(64);
  const glbDir = path.join(repo, 'docs', 'field-cache', fieldHash);
  mkdirSync(glbDir, {recursive: true});
  writeFileSync(path.join(glbDir, 'viewer-field.glb.gz'), Buffer.from('fake-glb'));

  // Run scrimmage with 3 branches + 1 infeasible local bot
  const badBotPath = path.join(repo, 'bad-local.json');
  writeJson(badBotPath, loadSampleConcept({id: 'starter-bot', name: 'Overweight Bot'}));

  const out = await runConceptScrimmage({
    projectRoot: repo,
    branches: ['pod-alpha', 'pod-beta', 'pod-gamma'],
    bots: [`bad-bot=${badBotPath}`],
    nicknames: ['pod-alpha=Override Alpha'],
    title: 'Workshop Scrimmage',
  }, {
    log: () => {},
    checkRunner: entry => entry.entrySlug === 'bad-bot'
      ? {checked: true, feasible: false, failedFindings: ['limit.mass: exceeds 125 lb cap']}
      : {checked: true, feasible: true, failedFindings: []},
    tournamentRunner: makeFakeTournamentRunner(entry => {
      if (entry.entrySlug === 'pod-beta') return 90;
      if (entry.entrySlug === 'pod-gamma') return 72;
      return 60;
    }),
    replayRunner: async ({siteAbs, projectRoot}) => {
      const replayDir = path.join(siteAbs, 'replays');
      mkdirSync(replayDir, {recursive: true});
      writeJson(path.join(replayDir, 'manifest.json'), {
        schema: 'agent-frc/concept-replay-manifest@1',
        runs: [{id: 'scrimmage-finals', mode: 'kinematic', score: {blue: 90, red: 60}}],
      });
      const fieldGlb = linkFieldGlbInManifest(replayDir, projectRoot, siteAbs);
      return {available: true, mode: 'kinematic', runId: 'scrimmage-finals', score: {blue: 90, red: 60}, href: './replays/index.html?run=scrimmage-finals', fieldGlb};
    },
  });

  // Host working tree must still be on main with CLEAN checkpoints
  assert.equal(git(repo, 'branch', '--show-current'), 'main');
  const afterDelta = computeCheckpointDelta({dir: path.join(repo, 'kickoff')});
  assert.equal(afterDelta.status, 'clean', `Host checkpoints must remain clean after scrimmage: ${JSON.stringify(afterDelta)}`);
  assert.deepEqual(afterDelta.changedCheckpoints, []);
  assert.deepEqual(afterDelta.staleCheckpoints, []);

  assert.equal(out.results.schema, SCRIMMAGE_SCHEMA);
  assert.equal(out.results.roster.length, 4);

  // Verify collision-free namespaced IDs & files on disk
  const ids = out.results.roster.map(r => r.namespacedId);
  assert.equal(new Set(ids).size, 4, 'Every imported bot must receive a unique namespaced ID');
  assert.ok(ids.includes('pod-alpha--starter-bot'));
  assert.ok(ids.includes('pod-beta--starter-bot'));
  assert.ok(ids.includes('pod-gamma--starter-bot'));

  // Verify different speeds preserved and UI-only nickname stripped from cloned concept@1 files (kernel compat)
  const alphaDoc = JSON.parse(readFileSync(path.join(out.outDir, 'bots', 'pod-alpha--starter-bot.json'), 'utf8'));
  const betaDoc = JSON.parse(readFileSync(path.join(out.outDir, 'bots', 'pod-beta--starter-bot.json'), 'utf8'));
  assert.equal(alphaDoc.id, 'pod-alpha--starter-bot');
  assert.equal(betaDoc.id, 'pod-beta--starter-bot');
  assert.equal(alphaDoc.nickname, undefined);
  assert.equal(betaDoc.nickname, undefined);
  assert.equal(alphaDoc.drive.topSpeed.value, 155);
  assert.equal(betaDoc.drive.topSpeed.value, 195);

  // Verify nickname resolution: CLI --nickname > bot-nicknames.json > concept.nickname
  const bySlug = Object.fromEntries(out.results.roster.map(r => [r.entrySlug, r]));
  assert.equal(bySlug['pod-alpha'].nickname, 'Override Alpha');
  assert.equal(bySlug['pod-alpha'].nicknameSource, 'cli');
  assert.equal(bySlug['pod-beta'].nickname, 'Lightning Bolt');
  assert.equal(bySlug['pod-beta'].nicknameSource, 'bot-nicknames');
  assert.equal(bySlug['pod-gamma'].nickname, 'Gamma Wedge');
  assert.equal(bySlug['pod-gamma'].selectionStage, 'CP3b-candidate');

  // Verify concept.nickname fallback (no CLI override, no bot-nicknames.json) + --branch-glob discovery
  const globOut = await runConceptScrimmage({
    projectRoot: repo,
    branchGlobs: ['refs/heads/pod-*'],
    noReplay: true,
    outDir: 'kickoff/scrimmage-glob',
    siteDir: 'docs/scrimmage-glob',
  }, {
    log: () => {},
    checkRunner: () => ({checked: true, feasible: true, failedFindings: []}),
    tournamentRunner: makeFakeTournamentRunner(() => 65),
  });
  const globAlpha = globOut.results.roster.find(r => r.entrySlug === 'pod-alpha');
  assert.equal(globAlpha.nickname, 'Alpha Cruiser');
  assert.equal(globAlpha.nicknameSource, 'concept');
  assert.equal(globOut.results.roster.length, 3);

  // Verify ranking & infeasible exclusion
  assert.equal(bySlug['pod-beta'].rank, 1);
  assert.equal(bySlug['pod-gamma'].rank, 2);
  assert.equal(bySlug['pod-alpha'].rank, 3);
  assert.equal(bySlug['bad-bot'].feasible, false);
  assert.equal(bySlug['bad-bot'].rank, null);

  // Verify fieldGlb linked in replay manifest
  const manifest = JSON.parse(readFileSync(path.join(out.siteDir, 'replays', 'manifest.json'), 'utf8'));
  assert.equal(manifest.fieldGlb, `../../field-cache/${fieldHash}/viewer-field.glb.gz`);

  // Verify rendered HTML + Project Hub + Concept Showcase phase switcher integration
  const html = readFileSync(out.indexPath, 'utf8');
  assert.match(html, /Lightning Bolt/);
  assert.match(html, /Gamma Wedge/);
  assert.match(html, /Override Alpha/);
  assert.match(html, /CP3b/);
  assert.match(html, /limit\.mass: exceeds 125 lb cap/);
  assert.match(html, /Watch 3D Scrimmage Showdown/);

  const hub = buildProjectHub({projectRoot: repo, siteDir: 'docs'});
  const scrPhase = hub.manifest.phases.find(p => p.id === 'scrimmage');
  assert.ok(scrPhase, 'Project Hub must include Scrimmage phase when docs/scrimmage/index.html exists');
  assert.equal(scrPhase.selectedNickname, 'Lightning Bolt');
  assert.match(readFileSync(hub.indexPath, 'utf8'), /scrimmage\/index\.html/);

  const conceptHtml = renderConceptShowcaseHtml({scrimmageHref: '../scrimmage/index.html', title: 'Test'});
  assert.match(conceptHtml, /data-phase-id="scrimmage"/);

  // Failing control: --strict-cp4 must refuse CP3b-only pod-gamma
  await assert.rejects(
    () => runConceptScrimmage({
      projectRoot: repo,
      branches: ['pod-alpha', 'pod-gamma'],
      strictCp4: true,
      noReplay: true,
    }, {log: () => {}, checkRunner: () => ({checked: true, feasible: true, failedFindings: []}), tournamentRunner: makeFakeTournamentRunner(() => 60)}),
    /--strict-cp4/,
  );
});

test('sharding splits > 8 bots around a shared anchor and merges paired B1 rows cleanly', () => {
  // Catches dropped bots, missing anchor overlap, or broken paired ranking merges when > 8 teams scrimmage.
  const entries = Array.from({length: 10}, (_, i) => ({
    namespacedId: `team-${i + 1}--bot`,
    entrySlug: `team-${i + 1}`,
  }));
  const batches = shardIntoBatches(entries, 8);
  assert.equal(batches.length, 2);
  assert.equal(batches[0].entries.length, 8);
  assert.equal(batches[1].entries.length, 3);
  assert.equal(batches[0].anchorId, 'team-1--bot');
  assert.equal(batches[1].anchorId, 'team-1--bot');
  assert.equal(batches[1].entries[0].namespacedId, 'team-1--bot');

  const batchResults = batches.map(b => ({
    batchId: b.id,
    anchorId: b.anchorId,
    results: {
      contexts: [{id: 'ctx-a'}, {id: 'ctx-b'}],
      ranking: b.entries.map(e => ({id: e.namespacedId, meanMargin: Number(e.entrySlug.split('-')[1]) * 2})),
      comparison: {
        cells: b.entries.flatMap(e => {
          const val = Number(e.entrySlug.split('-')[1]) * 2;
          return [
            {role: e.namespacedId, context: 'ctx-a', margin: val, meanRp: 2, trials: [{seed: 1, score: {blue: 50 + val, red: 50}}]},
            {role: e.namespacedId, context: 'ctx-b', margin: val + 4, meanRp: 3, trials: [{seed: 1, score: {blue: 54 + val, red: 50}}]},
          ];
        }),
      },
    },
  }));

  const merged = mergeShardedStudyResults(batchResults, entries, 'blue');
  assert.equal(merged.batchCount, 2);
  assert.equal(merged.anchorDrift, 0);
  assert.equal(merged.ranking.length, 10);
  assert.equal(merged.ranking[0].id, 'team-10--bot');
  assert.equal(merged.ranking[0].meanMargin, 22);
  assert.equal(merged.ranking[9].id, 'team-1--bot');
});

test('showdown matchup supports equitable fill (2-5), top-3 vs next-3 (>= 6), explicit --matchup, and escapes XSS', () => {
  // Catches unbalanced 3v3 slot filling, broken explicit matchup lookup, and unescaped nicknames in HTML.
  const makeEntries = n => Array.from({length: n}, (_, i) => ({
    namespacedId: `pod-${i + 1}--bot`,
    entrySlug: `pod-${i + 1}`,
    label: `pod-${i + 1}`,
    origId: 'bot',
    nickname: i === 0 ? '<script>alert(1)</script>' : `Bot ${i + 1}`,
    teamName: `Team ${i + 1}`,
    selectionStage: 'CP4-selected',
    rank: i + 1,
    feasible: true,
    checked: true,
    meanMargin: 20 - i,
    worstMargin: 10 - i,
    meanRp: 3,
    specs: {drive: 'swerve', massLb: 110, pieces: '2 tile', climb: 'L1'},
  }));

  const eq3 = selectShowdownMatchup(makeEntries(3));
  assert.equal(eq3.mode, 'equitable-fill');
  assert.equal(eq3.blue.length, 3);
  assert.equal(eq3.red.length, 3);

  const top6 = selectShowdownMatchup(makeEntries(7));
  assert.equal(top6.mode, 'top3-vs-next3');
  assert.deepEqual(top6.blue.map(e => e.entrySlug), ['pod-1', 'pod-2', 'pod-3']);
  assert.deepEqual(top6.red.map(e => e.entrySlug), ['pod-4', 'pod-5', 'pod-6']);

  const explicit = selectShowdownMatchup(makeEntries(6), {
    blueTokens: ['pod-1', 'pod-3', 'pod-5'],
    redTokens: ['pod-2', 'pod-4', 'pod-6'],
  });
  assert.equal(explicit.mode, 'explicit');
  assert.deepEqual(explicit.red.map(e => e.entrySlug), ['pod-2', 'pod-4', 'pod-6']);

  const html = renderScrimmageShowcaseHtml({
    title: 'XSS Check',
    roster: makeEntries(2),
    matchup: selectShowdownMatchup(makeEntries(2)),
    replay: {available: false},
    evaluation: {mode: 'kinematic', contexts: ['balanced'], seeds: [1], batchCount: 1},
  });
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('buildScrimmageFinalsScenario rebases corridorGraph, driver paths, and assigns 3v3 slots', t => {
  // Catches missing relative path rebasing in scrimmage-finals.json when written into kickoff/scrimmage/.
  const root = makeTempDir(t, 'scr-finals-');
  const kickoff = path.join(root, 'kickoff');
  const outAbs = path.join(kickoff, 'scrimmage');
  mkdirSync(outAbs, {recursive: true});
  const hostScen = path.join(kickoff, 'scenario.json');
  writeJson(hostScen, {
    id: 'host',
    season: '9999',
    corridorGraph: 'corridor-graph.json',
    customBehaviorsDir: 'custom_behaviors',
    robots: [
      {id: 'B1', alliance: 'BLUE', slot: 1, bot: 'b.json', behavior: 'h.json', driver: 'drivers/d1.json'},
      {id: 'R1', alliance: 'RED', slot: 1, bot: 'b.json', behavior: 'h.json', driver: 'veteran'},
    ],
  });
  const botA = path.join(outAbs, 'bots', 'a--bot.json');
  const botB = path.join(outAbs, 'bots', 'b--bot.json');
  const finalsPath = buildScrimmageFinalsScenario(hostScen, {
    blue: [{conceptFile: botA}],
    red: [{conceptFile: botB}],
  }, outAbs);
  const finals = JSON.parse(readFileSync(finalsPath, 'utf8'));
  assert.equal(finals.corridorGraph, '../corridor-graph.json');
  assert.equal(finals.customBehaviorsDir, '../custom_behaviors');
  assert.equal(finals.robots[0].bot, 'bots/a--bot.json');
  assert.equal(finals.robots[0].driver, '../drivers/d1.json');
  assert.equal(finals.robots[1].bot, 'bots/b--bot.json');
  assert.equal(finals.robots[1].driver, 'veteran');
});

test('CLI failing controls refuse < 2 entries and unknown git refs cleanly without stack traces', t => {
  // Catches silent success or ugly stack traces when invoked with < 2 bots or a nonexistent Git ref.
  const repo = makeTempDir(t, 'scr-ctrl-');
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'Control');
  createHostKickoffFixtures(repo);
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');

  const r1 = spawnSync(process.execPath, [CLI, '--project', repo, '--branch', 'main'], {encoding: 'utf8'});
  assert.equal(r1.status, 2);
  assert.match(r1.stderr, /at least 2/i);
  assert.equal(r1.stderr.includes('at file://'), false);

  const r2 = spawnSync(process.execPath, [CLI, '--project', repo, '--branch', 'main', '--branch', 'does-not-exist'], {encoding: 'utf8'});
  assert.equal(r2.status, 2);
  assert.match(r2.stderr, /Unknown Git ref/i);
  assert.equal(r2.stderr.includes('at file://'), false);
});
