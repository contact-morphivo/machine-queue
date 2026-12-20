"""Human-facing submission fields, independent of recipe and scheduling policy."""
import re

from . import MAX_NAME, check, text

MAX_SENTENCES = 5
NAME_HELP = (f"Use a short action and subject in the operator's language (up to {MAX_NAME} characters). "
             "Avoid raw commands, file paths and ticket IDs.")
DESCRIPTION_HELP = (f"Explain the purpose and expected result in 1 to {MAX_SENTENCES} sentences "
                    "in the operator's language. Omit credentials and private details.")
# Split after terminal punctuation, including quoted endings. Decimal points,
# version numbers and examples such as e.g. should not consume a sentence.
_END = re.compile(r"""[!?。！？؟।]|[.…](?=["'”’»)\]]*(?:\s|$|[A-ZĄĆĘŁŃÓŚŹŻ]))""")
_EXAMPLE = re.compile(r"\b(?:e\.g|i\.e|np|m\.in)\.(?=\s)", re.IGNORECASE)


def _description(value):
    error = "Invalid description. " + DESCRIPTION_HELP
    check(isinstance(value, str) and "\0" not in value, error)
    line = " ".join(value.split())
    parts = _END.split(_EXAMPLE.sub("", line))
    check(any(c.isalpha() for c in line) and sum(bool(re.search(r"\w", p)) for p in parts) <= MAX_SENTENCES, error)
    return line


def job_text(body, required):
    name = body.get("name")
    if not required and "description" not in body:
        return dict(label=text(name, MAX_NAME), display_name=name)
    check(isinstance(name, str) and name.isprintable() and len(name) <= MAX_NAME and any(c.isalpha() for c in name),
          "Invalid name. " + NAME_HELP)
    return dict(label=name.strip(), display_name=name.strip(), description=_description(body.get("description")))
