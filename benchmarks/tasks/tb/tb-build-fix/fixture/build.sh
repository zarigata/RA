#!/bin/bash
set -e
cp src/app.txt dist/app.txt
sed -i '1i # built' dist/app.txt
