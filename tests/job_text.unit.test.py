from unittest import TestCase

from omq import Fault, MAX_NAME
from omq.job_text import job_text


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
