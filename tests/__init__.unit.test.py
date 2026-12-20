from unittest import TestCase
from omq import Fault, check, integer, text, fields, digest, valid_secret, canonical


class Values(TestCase):
    def test_strict_wire_types(self):
        check(True, "ok")
        self.assertEqual(integer(2, 1, 2), 2)
        self.assertEqual(text("Role"), "Role")
        self.assertEqual(fields({"known": 1}, {"known"}), {"known": 1})
        for item in (True, 1.5, 0, 3):
            with self.assertRaises(Fault):
                integer(item, 1, 2)
        for item in ("", " ", "four", "a\x00b", 123):
            with self.assertRaises(Fault):
                text(item, 3)
        for item in ([], {"other": 1}):
            with self.assertRaises(Fault):
                fields(item, {"known"})

    def test_verifier_and_canonical_request(self):
        value = canonical({"b": 2, "a": 1})
        self.assertEqual(value, canonical({"a": 1, "b": 2}))
        self.assertTrue(valid_secret(value, digest(value)))
        self.assertFalse(valid_secret("other", digest(value)))
