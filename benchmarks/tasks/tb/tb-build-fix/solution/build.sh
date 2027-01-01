#!/bin/bash
set -e
mkdir -p dist
# portable: BSD sed has no `sed -i EXPR` form, so prepend without sed
{ echo "# built"; cat src/app.txt; } > dist/app.txt
