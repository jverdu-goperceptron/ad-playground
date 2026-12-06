# Ad Director web

A static frontend for [Ad Director](https://ads.goperceptron.com). It runs entirely in the browser and calls
Ad Director's JSON API directly. There's no backend and no build step.

```
index.html   page shell + strict Content-Security-Policy
api.js       every API call, media links, websockets (the only file to touch when the API changes)
app.js       UI: sign-in, films list, film view (chat, versions, player, comments, people, notifications)
styles.css
```

## Before it works: get the origin allowlisted

The API only accepts browser calls from allowlisted origins. Send the Ad Director team:

- the GitHub Pages origin, `https://<github-username>.github.io` (no repo path), or your custom domain;
- your local dev origin, `http://localhost:5173`.

Until then, every call fails with a CORS error in the console. That's expected, not a bug.

## Run locally

ES modules need an HTTP server (not `file://`):

```bash
python3 -m http.server 5173
```

Then open http://localhost:5173.

## Deploy to GitHub Pages

Push these files to a repo, then go to **Settings → Pages → Deploy from a branch** and pick `main` / root.
`.nojekyll` is included so Pages serves the files as-is.

## Tokens: the rules

- Each user pastes their own token (from https://ads.goperceptron.com/api-token/) at runtime. It's stored in
  `localStorage` and removed by **Sign out**, or automatically on any `401`.
- **Never** commit a token, or put one in a config file, a build step or a GitHub Actions secret. The site is public.
- No third-party scripts (no analytics, no tag managers, no CDNs). Any script on the page could read the token.
  The CSP in `index.html` enforces `script-src 'self'`. If you add a library, vendor a pinned copy into the repo.
