"""Run test files in one interpreter and keep each tier's count explicit."""
from collections import Counter
import importlib.util
import json
from pathlib import Path
import sys
import unittest

sys.path[:0] = [str(Path.cwd()), str(Path("tests").resolve()), str(Path("tools").resolve())]


def run(files):
    counts = Counter()
    suite = unittest.TestSuite()
    for i, path in enumerate(files):
        spec = importlib.util.spec_from_file_location(f"omq_test_{i}", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        tests = unittest.defaultTestLoader.loadTestsFromModule(module)
        if not tests.countTestCases():
            raise ValueError(f"No Python tests reported in {path}")
        counts[path.split(".")[-3]] += tests.countTestCases()
        suite.addTests(tests)
    result = unittest.TextTestRunner().run(suite)
    if not result.wasSuccessful() or result.skipped:
        raise SystemExit(1)
    print(json.dumps(counts))


if __name__ == "__main__":
    run(sys.argv[1:])
