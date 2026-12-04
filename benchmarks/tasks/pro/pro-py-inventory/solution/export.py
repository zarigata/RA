import csv


def export_csv(items, path):
    with open(path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["sku", "name", "qty"])
        for item in sorted(items, key=lambda i: i.sku):
            writer.writerow([item.sku, item.name, item.qty])
