class InsufficientFunds(Exception):
    pass


class Account:
    def __init__(self, name, balance_cents=0):
        self.name = name
        self.balance_cents = balance_cents

    def deposit(self, cents):
        self.balance_cents += cents

    def withdraw(self, cents):
        if cents > self.balance_cents:
            raise InsufficientFunds(self.name)
        self.balance_cents -= cents
