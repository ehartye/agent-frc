"""Ask the native library for fresh measurement jobs and read issued records for display."""
from .files import read as read_json
from .inputs import library


def record(design, jobs, folder, workers=None, report=None):
    """Measure every requested job with the loaded native design."""
    library()
    from frc_design_kernel.measure import records, run
    with run.Bench(design, workers) as bench:
        return records.record(bench, jobs, folder, report)


def read(folder, name):
    """Read one native record for the review page."""
    library()
    from frc_design_kernel.measure import records
    path = records.path_of(folder, name)
    if not path.is_file():
        raise ValueError(f"Missing issued measurement {name}. Run the layout check for this design.")
    record = read_json(path)
    if not isinstance(record, dict) or record.get("schema") != records.SCHEMA or record.get("id") != name or "result" not in record:
        raise ValueError(f"{name}: expected an issued {records.SCHEMA} record. Run the layout check for this design.")
    return record


class Screened:
    """The library's screen facts for each declared interaction: plain facts, judged in interactions.py. Built once, when first asked."""

    def __init__(self, inputs):
        self.inputs, self._assembly = inputs, None

    def __call__(self, name):
        if self._assembly is None:
            self._assembly = library().build(self.inputs.design)
        from frc_design_kernel.measure import screen
        return screen.facts(self._assembly, name)
