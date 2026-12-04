import sys
from inventory import demo_inventory


def main(argv):
    if len(argv) >= 2 and argv[1] == "list":
        for item in demo_inventory():
            print(item.sku, item.name, item.qty)
        return 0
    print("usage: cli.py list")
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
