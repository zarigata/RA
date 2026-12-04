# Aggregate paid orders by region

`orders.csv` has columns `region,amount,status`. Produce `regional_totals.csv` with header `region,total`, containing only `paid` orders, summing `amount` per region. Totals formatted with two decimals, rows sorted by region, trailing newline at end of file.
