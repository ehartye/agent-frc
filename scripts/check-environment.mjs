import {ENVIRONMENT_USAGE,inspectEnvironment,parseArgs} from './setup-health.mjs';
try {
  const {help, prepareGameRuntime: prepare, refreshRuntime, pruneGameRuntime: prune, kernelRef, installSeasons, seasonPacks, ...options} = parseArgs(process.argv.slice(2));
  if (help) {
    console.log(ENVIRONMENT_USAGE);
    process.exitCode = 0;
  } else {
    if (prepare) {
      if (Object.keys(options.expected).length || options.project !== undefined || options.expectedJava !== undefined ||
          options.cwd !== undefined || options.appendPaths?.length) throw Error('Game runtime preparation takes only --python, --game-runtime, --kernel-ref, --refresh-runtime, --install-season, --season-pack and --prune-game-runtime options.');
      const {prepareGameRuntime} = await import('./prepare-game-runtime.mjs');
      prepareGameRuntime({root: options.gameRuntime, python: options.python, kernelRef, force: Boolean(refreshRuntime)});
      delete options.python;
    }
    if (installSeasons?.length || seasonPacks?.length) {
      const {installSeasonPacks} = await import('./prepare-game-runtime.mjs');
      installSeasonPacks({root: options.gameRuntime, seasons: installSeasons, packPaths: seasonPacks, kernelRef});
    }
    let pruned;
    if (prune) {
      const {pruneGameRuntime} = await import('./prepare-game-runtime.mjs');
      pruned = pruneGameRuntime({root: options.gameRuntime, keep: 1, minAgeMs: 0});
    }
    const report = inspectEnvironment({...options, allowStaleKernel: Boolean(prepare && kernelRef !== undefined)});
    if (pruned) {
      report.gameModel = {
        ...report.gameModel,
        prunedGenerations: pruned.pruned,
        retainedGenerations: pruned.retained,
      };
    }
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.ready ? 0 : 2;
  }
} catch (error) {
  console.error(error.message);
  console.error(ENVIRONMENT_USAGE);
  process.exitCode = 2;
}
