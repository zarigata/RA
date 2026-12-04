# Add CSV export

Add a CSV export feature: create `export.py` with `export_csv(items, path)` writing header `sku,name,qty` then one row per item sorted by sku; wire `cli.py` so `python3 cli.py export <path>` exports the demo inventory. Items are `inventory.Item` objects. Run tests with `python3 -m unittest discover -s tests -v`. Do not modify the tests or `inventory.py`.
