from unittest import TestCase
from omq import FORBIDDEN, Fault, LEASE_SECONDS, digest
from omq.leases import grant, expired, verify, nested, pulse, receipt, confirm, action, scope
from support import job, clock, parent_proof


class Lease(TestCase):
    def setUp(self):
        self.now = clock()
        self.row = job(1)
        self.token, self.lease = grant(self.row, self.now)

    def test_owner_proof_separated_from_renewal_and_fenced_by_generation(self):
        self.assertNotIn(self.token, str(self.lease))
        self.assertFalse(expired(self.lease, self.now))
        verify(self.lease, digest(self.token), 1)
        for key, generation in (("x", 1), (self.token, 1), (digest(scope(self.token)), 1), (digest(self.token), 2)):
            with self.assertRaises(Fault):
                verify(self.lease, key, generation)
        self.now.advance(LEASE_SECONDS)
        self.assertTrue(expired(self.lease, self.now))
        with self.assertRaises(Fault):
            pulse(self.lease, self.now, 1)
        other = clock()
        other.boot = "two"
        self.assertTrue(expired(self.lease, other))
        self.assertEqual(self.lease["verifier"], digest(self.token))

    def test_serial_replay_receipt_and_nesting(self):
        self.now.advance(2)
        pulse(self.lease, self.now, 1)
        self.assertEqual(self.lease["serial"], 1)
        with self.assertRaises(Fault):
            pulse(self.lease, self.now, 1)
        proof = receipt(self.token, 1, 0)
        self.assertTrue(confirm(self.lease, proof))
        self.assertFalse(confirm(self.lease, dict(proof, exit_code=1)))
        timed = receipt(self.token, 1, 17, 100, "lease_lost")
        self.assertTrue(confirm(self.lease, timed))
        for bad in [dict(timed, ended_at=101), dict(timed, reason="success"), dict(timed, proof=None),
                    dict(timed, proof="😕"), dict(timed, exit_code=True), dict(timed, generation=True)]:
            self.assertFalse(confirm(self.lease, bad))
        parent = dict(self.row, state="running", pid=42, born=22)
        task = job(2)
        link = dict(ticket=1, generation=1)
        proof = parent_proof(scope(self.token))
        nested(task, parent, self.lease, link, 5, self.now, proof, lambda *args: True)
        self.assertEqual(task["parent"], 1)
        for bad in (dict(task, cores=10), dict(task, depends=[1]), dict(task, review={}),
                    dict(task, exclusive=True), dict(task, project_id="other")):
            with self.assertRaises(Fault):
                nested(bad, parent, self.lease, link, 5, self.now, proof, lambda *args: True)
        with self.assertRaises(Fault):
            nested(task, parent, self.lease, link, 5, self.now, proof, lambda *args: False)
        # The plain scope, another key, another ticket or grant, or no proof at all never nests.
        for forged in (None, parent_proof("bad"), parent_proof(self.token), parent_proof(scope(self.token), ticket=2),
                       parent_proof(scope(self.token), generation=2)):
            with self.assertRaises(Fault) as refused:
                nested(task, parent, self.lease, link, 5, self.now, forged, lambda *args: True)
            self.assertEqual(refused.exception.status, FORBIDDEN)
        with self.assertRaises(Fault):
            nested(task, parent, self.lease, dict(link, generation=2), 5, self.now, proof, lambda *args: True)
        self.assertEqual(action(parent), "run")
        self.assertEqual(action(dict(parent, state="fencing")), "stop")
