# Count errors per service

`app.log` contains log lines in the form `<timestamp> <service> <level> <message>`.

Count the `ERROR` lines per service and write the result to `summary.txt`, one line per service in the form `<service> <count>`, sorted by service name. End the file with a trailing newline.
