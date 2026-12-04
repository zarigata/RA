# Fix ledger transfer bugs

Run the tests with `python3 -m unittest discover -s tests -v`. Rules: amounts are integer cents; a transfer that exceeds the source balance must fail with `InsufficientFunds` and change nothing (no balance change, no history entry); successful transfers append one history entry. Fix `ledger.py` and/or `accounts.py`. Do not modify the tests.
