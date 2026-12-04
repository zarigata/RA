import heapq


class PriorityQueue:
    def __init__(self):
        self._heap = []

    def push(self, item, priority):
        heapq.heappush(self._heap, (priority, item))

    def pop(self):
        return heapq.heappop(self._heap)[1]

    def peek(self):
        if not self._heap:
            return None
        return self._heap[0][1]

    def __len__(self):
        return len(self._heap)
