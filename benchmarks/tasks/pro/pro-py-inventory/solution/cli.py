import sys
from export import export_csv
from inventory import demo_inventory


def main(argv):
    if len(argv) >= 2 and argv[1] == "list":
        for item in demo_inventory():
            print(item.sku, item.name, item.qty)
        return 0
    if len(argv) >= 3 and argv[1] == "export":
        export_csv(demo_inventory(), argv[2])
        return 0
    print("usage: cli.py list | export <path>")
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
