def parse(text):
    result = {}
    section = "default"
    result[section] = {}
    for raw in text.splitlines():
        line = raw.split("#")[0].strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1]
            result.setdefault(section, {})
            continue
        if "=" in line:
            key, value = line.split("=", 1)
            result[section][key.strip()] = value.strip().strip('"')
    return result
