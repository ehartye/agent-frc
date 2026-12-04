import {inspectEnvironment,parseArgs} from './setup-health.mjs';
try {
  const {prepareGameRuntime: prepare, ...options} = parseArgs(process.argv.slice(2));
  if (prepare) {
    if (Object.keys(options.expected).length || options.project !== undefined || options.expectedJava !== undefined ||
        options.cwd !== undefined || options.appendPaths?.length) throw Error('Game runtime preparation takes only --python and --game-runtime options.');
    const {prepareGameRuntime} = await import('./prepare-game-runtime.mjs');
    prepareGameRuntime({root: options.gameRuntime, python: options.python});
    delete options.python;
  }
  const report = inspectEnvironment(options);
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.ready ? 0 : 2;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
