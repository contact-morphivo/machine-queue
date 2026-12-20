from unittest import TestCase
from unittest.mock import Mock

from omq import FORBIDDEN, Fault, digest
from omq.proofs import (CHALLENGE_LIMIT, CHALLENGE_SECONDS, UNPROVEN, Challenges, authorization, client_proof, nonce,
                        offered, parse, same, server_proof)


class Proofs(TestCase):
    def test_client_and_server_proofs_bind_every_part_and_never_carry_the_key(self):
        verifier = digest("secret")
        header = authorization(verifier, "owner", "c" * 22, "n" * 22, "POST", "/v1/jobs")
        identity, challenge, own, proof = parse(header)
        self.assertEqual((identity, challenge, own), ("owner", "c" * 22, "n" * 22))
        self.assertTrue(same(proof, client_proof(verifier, "owner", "c" * 22, "n" * 22, "POST", "/v1/jobs")))
        self.assertNotIn(verifier, header)
        for changed in [("panel", "c" * 22, "n" * 22, "POST", "/v1/jobs"), ("owner", "d" * 22, "n" * 22, "POST", "/v1/jobs"),
                        ("owner", "c" * 22, "m" * 22, "POST", "/v1/jobs"), ("owner", "c" * 22, "n" * 22, "GET", "/v1/jobs"),
                        ("owner", "c" * 22, "n" * 22, "POST", "/v1/jobs?x=1")]:
            self.assertFalse(same(proof, client_proof(verifier, *changed)))
        # The server's proof is a different message, so a client proof cannot be echoed back.
        self.assertFalse(same(proof, server_proof(verifier, "owner", "c" * 22, "n" * 22)))
        self.assertFalse(same(None, proof))
        self.assertRegex(nonce(), r"^[A-Za-z0-9_-]{22}$")
        for value in [None, "", "Bearer " + "a" * 43, header + " ", header.replace("id=owner", "id=a b"),
                      header.replace("OMQ-Proof", "Queue-Proof")]:
            with self.assertRaises(Fault) as refused:
                parse(value)
            self.assertEqual(refused.exception.status, FORBIDDEN)

    def test_only_a_well_formed_challenge_is_answered(self):
        self.assertEqual(offered({"challenge": "c" * 22}), "c" * 22)
        for reply in [None, [], {}, {"challenge": 1}, {"challenge": "c" * 21}, {"challenge": "../" + "c" * 19}]:
            with self.assertRaisesRegex(Fault, UNPROVEN):
                offered(reply)

    def test_challenges_are_single_use_expire_and_stay_bounded(self):
        clock = Mock(return_value=10.0)
        open_ = Challenges(clock)
        first = open_.issue()
        self.assertTrue(open_.take(first))
        self.assertFalse(open_.take(first))
        self.assertFalse(open_.take("unknown"))
        late = open_.issue()
        clock.return_value += CHALLENGE_SECONDS + 1
        self.assertFalse(open_.take(late))
        stale = open_.issue()
        clock.return_value += CHALLENGE_SECONDS + 1
        fresh = open_.issue()
        self.assertNotIn(stale, open_.open)
        issued = [open_.issue() for _ in range(CHALLENGE_LIMIT)]
        self.assertEqual(len(open_.open), CHALLENGE_LIMIT)
        self.assertNotIn(fresh, open_.open)
        self.assertTrue(open_.take(issued[-1]))
