from unittest import TestCase

from omq import Fault, MAX_NAME
from omq.job_text import MAX_REASON, exclusive_reason, job_text


class JobText(TestCase):
    def test_title_and_five_sentences_are_preserved(self):
        title = "Sprawdź sumy raportu"
        for text in ("Read version 2.5. Compare e.g. the totals. Check! Why? Report differences",
                     "Zapisz np. wyniki. Zbierz dane… Porównaj! „Gotowe?” Pokaż raport.",
                     "一。二。三！四？五。", "One... Two?! Three! Four. Five.",
                     "One sentence without a full stop"):
            with self.subTest(text=text):
                self.assertEqual(job_text(dict(name=title, description=text), True),
                                 dict(label=title, display_name=title, description=text))
        self.assertEqual(job_text(dict(name="A" * MAX_NAME, description="  Test.\n Report. "), True)["description"],
                         "Test. Report.")

    def test_invalid_or_missing_metadata_is_actionable(self):
        for name in (None, 42, "  ", "First\nSecond", "X" * (MAX_NAME + 1), "#123"):
            with self.subTest(name=name), self.assertRaisesRegex(Fault, "name"):
                job_text(dict(name=name, description="Do the work."), True)
        for text in (None, 42, "", "   ", "...", "bad\0text", "A. B. C. D. E. F.",
                     "One. Two. Three. Four! Five? Six", "一。二。三。四。五。六。",
                     "One!Two?Three!Four!Five!Six!", "One.Two.Three.Four.Five.Six.",
                     "One. Two. Three. Four. Five. Six."):
            with self.subTest(text=text), self.assertRaisesRegex(Fault, "description.*5 sentences"):
                job_text(dict(name="Check totals", description=text), False)
        with self.assertRaisesRegex(Fault, "description"):
            job_text(dict(name="Check totals"), True)
        self.assertEqual(job_text({"name": "build"}, False), dict(label="build", display_name="build"))

    def test_lost_letters_are_refused_with_guidance_but_questions_pass(self):
        # A Windows PowerShell 5.1 pipe replaces every non-ASCII letter with "?".
        for body in (dict(name="Zg?o? b??d", description="Check totals."),
                     dict(name="Check totals", description="Por?wnaj wyniki. Poka? r??nice."),
                     dict(name="Check totals", description="Broken \ufffd text."),
                     dict(name="Check", description="Pr?ba.")):
            with self.subTest(body=body), self.assertRaisesRegex(Fault, "Letters were lost.*OutputEncoding"):
                job_text(body, True)
        with self.assertRaisesRegex(Fault, "Invalid name. Letters were lost"):
            job_text(dict(name="gr??d"), False)
        # A lost letter at the end of a word looks like a question and passes.
        self.assertEqual(job_text(dict(name="Sprawd? sumy"), False)["label"], "Sprawd? sumy")
        for text in ("Is it ready? Report the totals.", "Why?", "Ready?! Then report.", "Czy gotowe? Pokaż różnice."):
            with self.subTest(text=text):
                self.assertEqual(job_text(dict(name="Check?", description=text), True)["description"], text)

    def test_exclusive_reason_is_one_printable_intact_line(self):
        self.assertEqual(exclusive_reason("  The profiler needs an idle GPU. "), "The profiler needs an idle GPU.")
        self.assertEqual(len(exclusive_reason("x" * MAX_REASON)), MAX_REASON)
        for value in (None, 1, "", "   ", "two\nlines", "x" * (MAX_REASON + 1)):
            with self.subTest(value=value), self.assertRaisesRegex(Fault, "exclusive_reason.*one printable line"):
                exclusive_reason(value)
        with self.assertRaisesRegex(Fault, "exclusive_reason. Letters were lost"):
            exclusive_reason("Pomiar wymaga ca?ej maszyny")
