def drain(queue):
    out = []
    while len(queue) > 0:
        out.append(queue.pop())
    return out
