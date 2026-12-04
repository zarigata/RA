# Merge env files

Merge `base.env` and `override.env` into `merged.env`:

- `override.env` wins on duplicate keys;
- drop comments and blank lines;
- one `KEY=value` per line, keys sorted alphabetically;
- trailing newline at end of file.
