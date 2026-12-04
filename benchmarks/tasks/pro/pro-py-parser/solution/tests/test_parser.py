import unittest
from loader import load
from parser import parse


class ParserTests(unittest.TestCase):
    def test_hash_inside_quotes_is_kept(self):
        out = parse('[app]\ncolor = "#ff0000" # brand\n')
        self.assertEqual(out["app"]["color"], "#ff0000")

    def test_section_with_spaces_and_empty_value(self):
        out = parse("[my section]\nempty =\nname = ra\n")
        self.assertEqual(out["my section"]["empty"], "")
        self.assertEqual(out["my section"]["name"], "ra")

    def test_duplicate_keys_last_wins_and_default_section(self):
        out = parse("mode = a\nmode = b\n")
        self.assertEqual(out["default"]["mode"], "b")

    def test_loader_merges_over_defaults(self):
        out = load("[app]\nport = 8080\n", {"app": {"port": "3000", "host": "x"}})
        self.assertEqual(out["app"], {"port": "8080", "host": "x"})


if __name__ == "__main__":
    unittest.main()
