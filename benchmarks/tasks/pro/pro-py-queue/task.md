# Fix the priority queue

`queue.PriorityQueue`: lower priority number pops first; equal priorities pop in insertion order (FIFO); `peek()` on an empty queue raises `IndexError`; `pop()` on empty raises `IndexError`; `len()` tracks items. `worker.drain(queue)` pops everything into a list. Make `python3 -m unittest discover -s tests -v` pass. Do not modify the tests.
