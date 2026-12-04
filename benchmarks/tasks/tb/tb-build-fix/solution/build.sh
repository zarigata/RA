#!/bin/bash
set -e
mkdir -p dist
cp src/app.txt dist/app.txt
sed -i '1i # built' dist/app.txt
