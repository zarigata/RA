from parser import parse


def load(text, defaults):
    parsed = parse(text)
    merged = {s: dict(v) for s, v in defaults.items()}
    for section, values in parsed.items():
        merged.setdefault(section, {}).update(values)
    return merged
