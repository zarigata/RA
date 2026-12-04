import unittest
from accounts import InsufficientFunds
from ledger import Ledger


class LedgerTests(unittest.TestCase):
    def setUp(self):
        self.ledger = Ledger()
        self.ledger.open("ana", 1000)
        self.ledger.open("bo", 500)

    def test_transfer_moves_cents(self):
        self.ledger.transfer("ana", "bo", 300)
        self.assertEqual(self.ledger.accounts["ana"].balance_cents, 700)
        self.assertEqual(self.ledger.accounts["bo"].balance_cents, 800)
        self.assertEqual(self.ledger.history, [("ana", "bo", 300)])

    def test_overdraft_rejected_atomically(self):
        with self.assertRaises(InsufficientFunds):
            self.ledger.transfer("ana", "bo", 1001)
        self.assertEqual(self.ledger.accounts["ana"].balance_cents, 1000)
        self.assertEqual(self.ledger.accounts["bo"].balance_cents, 500)
        self.assertEqual(self.ledger.history, [])

    def test_exact_balance_transfer_allowed(self):
        self.ledger.transfer("bo", "ana", 500)
        self.assertEqual(self.ledger.accounts["bo"].balance_cents, 0)


if __name__ == "__main__":
    unittest.main()
