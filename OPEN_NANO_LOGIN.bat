@echo off
cd /d "D:\NANO LOGIN\LOGIN"
set PORT=5500
start "" http://localhost:5500/index.html
node server.js
