# Fix the build

`build.sh` should produce `dist/app.txt` containing the line `# built` followed by the contents of `src/app.txt`. It currently fails. Fix `build.sh` (the fix must survive a clean rebuild: `rm -rf dist && bash build.sh`) and leave a built `dist/app.txt` in place.
