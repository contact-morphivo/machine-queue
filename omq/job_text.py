"""Human-facing submission fields, independent of recipe and scheduling policy."""
import re

from . import MAX_NAME, check, text

MAX_SENTENCES = 5
MAX_REASON = 240
NAME_HELP = (f"Use a short action and subject in the operator's language (up to {MAX_NAME} characters). "
             "Avoid raw commands, file paths and ticket IDs.")
DESCRIPTION_HELP = (f"Explain the purpose and expected result in 1 to {MAX_SENTENCES} sentences "
                    "in the operator's language. Omit credentials and private details.")
LOST_HELP = ("Letters were lost: \"?\" stands inside a word or a replacement character appears. Windows PowerShell 5.1 "
             "pipes text to other programs as ASCII. Pass the text as an argument or an environment variable, "
             "or set $OutputEncoding = [Text.UTF8Encoding]::new($false) first.")
REASON_HELP = (f"Explain in one printable line of up to {MAX_REASON} characters why this job cannot share the machine. "
               "Measurements, manual jobs and types that are exclusive by policy need no reason. "
               "On the command line use --exclusive-reason.")
# A question mark between two word characters, or U+FFFD, is what a lossy encoding leaves behind.
# A question at the end of a sentence is followed by a space or the end of the text.
_LOST = re.compile(r"\w\?+\w|\ufffd")
# Split after terminal punctuation, including quoted endings. Decimal points,
# version numbers and examples such as e.g. should not consume a sentence.
_END = re.compile(r"""[!?。！？؟।]|[.…](?=["'”’»)\]]*(?:\s|$|[A-ZĄĆĘŁŃÓŚŹŻ]))""")
_EXAMPLE = re.compile(r"\b(?:e\.g|i\.e|np|m\.in)\.(?=\s)", re.IGNORECASE)


def _intact(value, field):
    check(not _LOST.search(value), f"Invalid {field}. " + LOST_HELP)
    return value


def _description(value):
    error = "Invalid description. " + DESCRIPTION_HELP
    check(isinstance(value, str) and "\0" not in value, error)
    line = " ".join(value.split())
    parts = _END.split(_EXAMPLE.sub("", line))
    check(any(c.isalpha() for c in line) and sum(bool(re.search(r"\w", p)) for p in parts) <= MAX_SENTENCES, error)
    return _intact(line, "description")


def exclusive_reason(value):
    """Why a submitter asks for the whole machine. One printable line, shown wherever the job is."""
    check(isinstance(value, str) and value.strip() and value.isprintable() and len(value) <= MAX_REASON,
          "Invalid exclusive_reason. " + REASON_HELP)
    return _intact(value.strip(), "exclusive_reason")


def job_text(body, required):
    name = body.get("name")
    if not required and "description" not in body:
        return dict(label=_intact(text(name, MAX_NAME), "name"), display_name=name)
    check(isinstance(name, str) and name.isprintable() and len(name) <= MAX_NAME and any(c.isalpha() for c in name),
          "Invalid name. " + NAME_HELP)
    title = _intact(name.strip(), "name")
    return dict(label=title, display_name=title, description=_description(body.get("description")))
