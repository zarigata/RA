# Repair broken symlinks

The real files were moved into `assets/`, but the symlinks `readme.link` and `logo.link` in the root still point at the old locations and are broken. Repoint both symlinks at the corresponding files in `assets/` (relative targets are fine) so reading through each link returns the file content.
