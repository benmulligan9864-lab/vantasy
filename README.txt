VIRTUAL FANTASY — FIXED LOCAL VERSION

WHY THE MATCH LIST WAS EMPTY
The previous version asked the browser to fetch Squiggle directly. Squiggle's current API rules say websites should fetch data from their own server, and its API may refuse browser-referrer requests. This version adds a tiny local Node.js server that fetches AFL data and caches it for 60 seconds.

FILES
- index.html
- style.css
- script.js
- server.js

START IT
1. Install Node.js 18 or newer if it is not already installed.
2. Put all four files in the same folder.
3. Open that folder in VS Code.
4. In VS Code choose Terminal > New Terminal.
5. Type: node server.js
6. Leave that terminal running.
7. Open http://localhost:3000 in Chrome.

IMPORTANT
Do not double-click index.html. Open http://localhost:3000 instead.
The AFL feed is cached for one minute to avoid repeatedly requesting the same data.
At times when the AFL season has ended, the home page will show the latest completed matches rather than a blank page. The Matches page shows all fixtures returned for the current year.

COLLEGE FOOTBALL
The College Football tab needs a CFBD API key. Enter it in Data settings. The key is kept in your browser's local storage and sent to your local server only when you request college football data. Do not publish or share the key.

If no games appear, visit http://localhost:3000/api/health first. It should show:
{"ok":true,"message":"Virtual Fantasy server is running"}
