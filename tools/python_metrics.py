"""Static checks for Python provider modules. Use the same keys as the TypeScript checks."""
import ast
import json
from pathlib import Path
import sys


def uses(tree):
    return {getattr(node, "id", None) or getattr(node, "attr", None)
            for node in ast.walk(tree) if isinstance(node, (ast.Name, ast.Attribute))
            and isinstance(node.ctx, ast.Load)}


def read(path):
    return ast.parse(Path(path).read_text(encoding="utf-8"), filename=path)


def inspect(files, tests):
    report = {"deadCode": [], "testOnly": [], "magicNumbers": [], "duplicateConstants": []}
    declarations = {}
    consumers = set()
    tested = set()
    values = {}
    for path in tests:
        tested.update(uses(read(path)))
    for path in files:
        tree = read(path)
        consumers.update(uses(tree))
        assigned = {}
        for definition in tree.body:
            if not isinstance(definition, (ast.Assign, ast.AnnAssign)):
                continue
            value = definition.value
            if isinstance(value, ast.Constant):
                assigned[value] = value.value
            elif isinstance(value, ast.UnaryOp) and isinstance(value.op, (ast.UAdd, ast.USub)) and isinstance(value.operand, ast.Constant):
                # The AST stores the sign as an operator, including in named JSON-RPC error codes.
                assigned[value.operand] = ast.literal_eval(value)
        for node in ast.walk(tree):
            at = f"{path}:{getattr(node, 'lineno', 0)}"
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                declarations[node.name] = at
            if not isinstance(node, ast.Constant) or type(node.value) not in (int, float, str):
                continue
            if node in assigned:
                constant = assigned[node]
                if constant in values:
                    report["duplicateConstants"].append(f"{at} repeats {values[constant]}")
                values[constant] = at
            elif type(node.value) in (int, float) and node.value not in (0, 1, 2):
                report["magicNumbers"].append(f"{at} {node.value}")
    # Constructors and protocol hooks are invoked by the language and standard library.
    implicit = {"__init__", "__enter__", "__exit__", "__post_init__", "__call__",
                "do_GET", "do_POST", "log_message", "service_actions", "handle_error"}
    for name in sorted(declarations.keys() - consumers - implicit):
        report["testOnly" if name in tested else "deadCode"].append(f"{declarations[name]} {name}")
    return report


if __name__ == "__main__":
    print(json.dumps(inspect(**json.load(sys.stdin))))
