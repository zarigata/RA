# Fix the INI parser

`parser.parse(text)` parses INI text into `{section: {key: value}}`. Rules: `#` starts a comment only outside double quotes; quoted values keep their inner content verbatim (quotes stripped); section names may contain spaces; duplicate keys: last wins; empty values are `""`; keys before any section go to section `"default"`. `loader.load(text, defaults)` merges parsed values over a defaults dict of the same shape. Make `python3 -m unittest discover -s tests -v` pass. Do not modify the tests.
