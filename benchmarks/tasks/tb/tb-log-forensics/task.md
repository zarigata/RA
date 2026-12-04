# Log forensics

`access.log` lines start with the client IP and include the HTTP status code as the second-to-last field. Find the IP with the most `500` responses and write just that IP (plus a trailing newline) to `answer.txt`.
