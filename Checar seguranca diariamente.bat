@echo off
cd /d "%~dp0"
if not exist data mkdir data
if not exist data\security-reports mkdir data\security-reports
npm.cmd run security-check >> data\security-reports\ultimo-check.log 2>&1
