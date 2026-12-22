#!/bin/bash
# portable: BSD wc pads the count with leading spaces
count=$(wc -l < data/input.txt | tr -d '[:space:]')
echo "done: $count" > output.txt
