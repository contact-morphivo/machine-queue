"""Run a virtual morning using only authenticated tools and disposable services."""
from contextlib import ExitStack
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from omq import MINUTE
from omq.client import call
from .lab import Host

# Simulated CPU percentage and resident GiB, independent of the requested reservations.
SAMPLES = {"build": (51, 9), "validation": (17, 2), "benchmark": (9, 2),
           "preview": (57, 1), "export": (92, 2), "contrast": (71, 1)}

ATLAS = {
    "compiler": {"build": dict(cores=6, mem_gb=12, labels=dict(en="Build", pl="Kompilacja"))},
    "data": {"validation": dict(cores=2, mem_gb=3, labels=dict(en="Tests", pl="Testy"))},
    "render": {"benchmark": dict(access="exclusive", gpu_slots=1, measurement=True,
                                 labels=dict(en="Measurement", pl="Pomiar"))},
}
BEACON = {"studio": {
    "preview": dict(cores=1, labels=dict(en="Preview", pl="Podgląd")),
    "export": dict(cores=1, labels=dict(en="Export", pl="Eksport")),
    "contrast": dict(cores=1, labels=dict(en="Contrast", pl="Kontrast")),
}}


def compilation(atlas):
    revision = atlas.snapshot()["status"]["revision"]
    call(atlas.home, "panel", "/api/headroom", dict(revision=revision, headroom=dict(cpu_percent=20, ram_gb=4)))
    for agent, project in (("ada", "compiler"), ("leo", "data"), ("kai", "render")):
        atlas.authorize(agent, project)
    build = atlas.submit("ada", "compiler", "build", "Build shared libraries",
                         "Compile the libraries for the next release and report any errors.", 8)
    tests = atlas.submit("leo", "data", "validation", "Validate the sample data",
                         "Check that the test dataset still matches the schema.", 3)
    measure = atlas.submit("kai", "render", "benchmark", "Measure frame times",
                           "Run 100 scenes with the GPU to itself and report the slowest frames.", 6)
    atlas.step()
    return build, tests, measure


def artwork(beacon):
    beacon.authorize("mira", "studio")
    preview = beacon.submit("mira", "studio", "preview", "Prepare the cover preview",
                            "Apply the approved colors to a proof of the cover.", 1,
                            review=dict(question="Use the blue cover for the printed edition?",
                                        impact="The preview, export and contrast check need your choice."))
    export = beacon.submit("mira", "studio", "export", "Export print files",
                           "Prepare a print-ready bundle from the proof.", 4, depends=[preview])
    contrast = beacon.submit("mira", "studio", "contrast", "Check text contrast",
                             "Flag low-contrast labels on the cover.", 1, depends=[preview])
    beacon.step()
    return preview, export, contrast


def morning(root, stack):
    atlas = Host(stack, root / "atlas", (10, 24, 1), ATLAS, SAMPLES)
    beacon = Host(stack, root / "beacon", (1, 4, 0), BEACON, SAMPLES)
    story = {}

    def capture(scene):
        story[scene] = {"Atlas": atlas.snapshot(), "Beacon": beacon.snapshot()}

    def advance(minute):
        for host in (atlas, beacon):
            host.advance(minute)

    build, tests, benchmark = compilation(atlas)
    capture("parallel")
    advance(2)
    preview, export, contrast = artwork(beacon)
    capture("question")
    advance(3)
    atlas.finish(tests)
    beacon.change("mira", "answered", ticket=preview, question_revision=1)
    beacon.change("orchestrator", "set_priority", ticket=export, priority=1)
    beacon.step()
    capture("decision")
    beacon.change("orchestrator", "set_mode", mode="shortest")
    advance(4)
    beacon.finish(preview)
    capture("shortest")
    advance(5)
    beacon.finish(contrast)
    advance(8)
    atlas.finish(build)
    capture("exclusive")
    advance(9)
    beacon.finish(export)
    advance(10)
    atlas.change("kai", "progress", ticket=benchmark, generation=1, done=20, total=100, stage="Scenes")
    capture("progress")
    atlas.change("kai", "set_estimate", ticket=benchmark, estimate_seconds=10 * MINUTE, uncertainty="60s")
    capture("revision")
    advance(12)
    atlas.restart()
    atlas.change("kai", "progress", ticket=benchmark, generation=1, done=40, total=100, stage="Scenes")
    capture("recovery")
    advance(18)
    atlas.change("kai", "progress", ticket=benchmark, generation=1, done=100, total=100, stage="Scenes")
    atlas.finish(benchmark)
    capture("history")
    return story


def record():
    with TemporaryDirectory() as directory, ExitStack() as stack:
        story = morning(Path(directory), stack)
        for machines in story.values():
            for name, state in machines.items():
                state["status"]["machine"] = name
        return story


if __name__ == "__main__":
    print(json.dumps(record()))
