@echo off
rem FEVERBUG launcher (formerly RA, Windows): dispatch the same CLI as ra.
bun "%~dp0..\src\cli.ts" %*
