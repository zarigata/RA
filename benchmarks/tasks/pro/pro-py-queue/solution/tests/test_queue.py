import unittest
from queue import PriorityQueue
from worker import drain


class QueueTests(unittest.TestCase):
    def test_priority_order(self):
        q = PriorityQueue()
        q.push("low", 5)
        q.push("high", 1)
        q.push("mid", 3)
        self.assertEqual(drain(q), ["high", "mid", "low"])

    def test_fifo_within_same_priority(self):
        q = PriorityQueue()
        q.push("first", 2)
        q.push("second", 2)
        q.push("third", 2)
        self.assertEqual(drain(q), ["first", "second", "third"])

    def test_peek_and_pop_on_empty_raise(self):
        q = PriorityQueue()
        with self.assertRaises(IndexError):
            q.peek()
        with self.assertRaises(IndexError):
            q.pop()

    def test_peek_does_not_remove(self):
        q = PriorityQueue()
        q.push("a", 1)
        self.assertEqual(q.peek(), "a")
        self.assertEqual(len(q), 1)


if __name__ == "__main__":
    unittest.main()
