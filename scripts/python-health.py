"""Selected installed-library probe; no installer/network/robot actions."""
import contextlib, importlib, importlib.metadata, importlib.util, io, json, os, sys
from pathlib import Path


def game_kernel(wheel, digest):
    """Read the wheel install receipt and verify that the consumed kernel packages came from that wheel."""
    import zipfile

    wheel = Path(wheel).resolve()
    distribution = importlib.metadata.distribution('frc-design-kernel')
    direct = json.loads(distribution.read_text('direct_url.json') or '{}')
    hashes = direct.get('archive_info', {}).get('hashes', {})
    if hashes.get('sha256') != digest or direct.get('url') != wheel.as_uri():
        raise ValueError('Installed kernel does not come from the prepared wheel')

    packages = ('frc_design_kernel', 'game_model', 'game_model_seasons')
    with zipfile.ZipFile(wheel) as archive:
        for name in archive.namelist():
            if name.endswith('/') or name.split('/')[0] not in packages:
                continue
            installed = distribution.locate_file(name)
            if installed.read_bytes() != archive.read(name):
                raise ValueError(f'Installed kernel file differs from the prepared wheel: {name}')

    for package in packages:
        spec = importlib.util.find_spec(package)
        location = Path(distribution.locate_file(package)).resolve()
        if spec is None or [Path(p).resolve() for p in spec.submodule_search_locations or ()] != [location]:
            raise ValueError(f'Python imports {package} outside the prepared wheel installation')

    from frc_design_kernel import load
    from game_model import MODEL_VERSION, EventKind, Piece
    from game_model.answers import ANSWERS_VERSION
    from game_model.batch import robot_json
    from game_model.geometry_cli import geometry_report
    from game_model.installed import load_installed
    from game_model.referee import Referee
    return dict(distributionVersion=distribution.version, modelVersion=MODEL_VERSION, answersVersion=ANSWERS_VERSION)


def game_runtime_probe(wheel, digest):
    interpreter = dict(executable=sys.executable, version=sys.version.split()[0], prefix=sys.prefix,
                       basePrefix=sys.base_prefix, virtualEnvironment=sys.prefix != sys.base_prefix,
                       baseExecutable=os.path.normcase(os.path.realpath(sys._base_executable)))
    kernel = None
    if sys.version_info[:2] == (3, 14):
        try:
            kernel = game_kernel(wheel, digest)
        except (OSError, ValueError, ImportError, LookupError) as error:
            kernel = dict(error=str(error))
    print(json.dumps(dict(interpreter=interpreter, kernel=kernel), allow_nan=False))


if sys.argv[1] == '--game-runtime':
    game_runtime_probe(*sys.argv[2:])
    sys.exit(0)

specs=json.loads(sys.argv[1])
test_context=len(sys.argv)>2
if test_context:
 sys.path.extend(os.path.abspath(path) for path in json.loads(sys.argv[2]))
interpreter=dict(executable=sys.executable,version=sys.version.split()[0],prefix=sys.prefix,
                 basePrefix=sys.base_prefix,virtualEnvironment=sys.prefix!=sys.base_prefix)
if test_context:
 interpreter.update(workingDirectory=os.getcwd(),importPath=list(sys.path))
rows=[]
for item in specs:
 row=dict(item)
 try: row['version']=importlib.metadata.version(item['distribution'])
 except importlib.metadata.PackageNotFoundError: row['version']=None
 # A library installed from a Git repository records the commit it was installed at. Information only.
 try: row['commit']=(json.loads(importlib.metadata.distribution(item['distribution']).read_text('direct_url.json') or '{}').get('vcs_info') or {}).get('commit_id')
 except Exception: row['commit']=None
 try:
  with contextlib.redirect_stdout(io.StringIO()),contextlib.redirect_stderr(io.StringIO()):module=importlib.import_module(item['module'])
  row['importStatus']='ok';row['origin']=getattr(module,'__file__',None)
 except Exception as error:
  row['importStatus']='failed';row['errorType']=type(error).__name__;row['error']=str(error) if test_context else str(error)[:600]
  if test_context:
   try:
    spec=importlib.util.find_spec(item['module'])
    row['origin']=spec.origin if spec else None
   except Exception:
    row['origin']=None
 rows.append(row)
print(json.dumps(dict(interpreter=interpreter,libraries=rows),allow_nan=False))
