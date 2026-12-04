class Item:
    def __init__(self, sku, name, qty):
        self.sku = sku
        self.name = name
        self.qty = qty


def demo_inventory():
    return [
        Item("B-2", "bolt", 40),
        Item("A-1", "anchor", 5),
        Item("C-3", "clamp", 12),
    ]
