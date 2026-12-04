from accounts import Account, InsufficientFunds


class Ledger:
    def __init__(self):
        self.accounts = {}
        self.history = []

    def open(self, name, balance_cents=0):
        acct = Account(name, balance_cents)
        self.accounts[name] = acct
        return acct

    def transfer(self, src, dst, cents):
        self.history.append((src, dst, cents))
        self.accounts[src].withdraw(cents)
        self.accounts[dst].deposit(cents)
