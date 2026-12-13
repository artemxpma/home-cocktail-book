# Home Cocktail Book

A private cocktail menu, recipe book and bar inventory. It's a static site (HTML, CSS and plain JavaScript modules) with no build step and no dependencies. It is hosted on GitHub Pages and keeps a shared inventory in `data/inventory.json` in the same repository, which it saves through the GitHub REST API.

- **Browsing needs no login.** The menu, recipes and availability all work for anyone with the link.
- **Changing the inventory needs a token.** You paste a fine-grained GitHub token into Settings. It is kept in this browser tab only (`sessionStorage`) and sent only to `api.github.com`.

---

## 1. Put it on GitHub

1. Create a new repository, for example `home-cocktail-book`.
   - Make it **public** unless you pay for GitHub Pro: GitHub Pages on a private repository needs a paid plan. Public is fine here. No token is ever committed, and the only things visible are the recipes and which bottles you have.
2. Upload the contents of this folder to the root of the default branch (`main`). Either drag and drop in *Add file → Upload files*, or run:
   ```bash
   git init && git add . && git commit -m "Home Cocktail Book"
   git branch -M main
   git remote add origin https://github.com/<you>/home-cocktail-book.git
   git push -u origin main
   ```
3. **Settings → Pages → Build and deployment**: Source = *Deploy from a branch*, Branch = `main`, folder = `/ (root)`. Save.
4. After a minute or so the site is live at `https://<you>.github.io/home-cocktail-book/`.

The empty `.nojekyll` file stops GitHub from running Jekyll on the site.

## 2. Create the token (fine-grained PAT)

1. Go to GitHub → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**
   (direct link: <https://github.com/settings/personal-access-tokens/new>).
2. **Token name:** `Home Cocktail Book`. **Expiration:** pick what suits you (90 days is a sensible default).
3. **Repository access:** *Only select repositories* → choose `home-cocktail-book` only.
4. **Permissions → Repository permissions → Contents:** **Read and write**. Leave everything else at *No access*. GitHub adds *Metadata: Read* automatically.
5. Generate it and copy the token (it starts with `github_pat_`). GitHub shows it only once. Keep it in your password manager.

## 3. Connect the site

1. Open the site and go to **Settings**.
2. On GitHub Pages, **Repository** is filled in automatically from the address (owner, repository, branch `main`, file `data/inventory.json`). Change it if you renamed anything, then click **Save & reload**.
3. Paste the token into **GitHub connection** and click **Connect**. The site checks the token with GitHub and then shows *Connected as …*.
   - **Disconnect** removes the token from the browser.
   - **Clear** empties the token field.
   - **Remember on this device** is off by default. Ticking it stores the token in `localStorage` so it survives closing the browser. Only use it on a private device.
4. Go to **Inventory** and toggle items. Changes save automatically after about a second. The pill in the top right shows *Saving… → Saved*. Each save is a small commit to `data/inventory.json`.

On a second device, open the site and connect the same way (or with a second token). Both devices then see the same inventory.

## How sync works

| Situation | What happens |
|---|---|
| Opening the site | The app reads the newest `inventory.json` from the GitHub API. Without a token it reads a public repo directly, or falls back to the copy published on Pages. |
| Saving | `PUT /repos/{owner}/{repo}/contents/{path}` with the file's current **SHA**. GitHub refuses the write if the file has changed since it was loaded. |
| Someone else saved first, **different items** | The app fetches the new version, merges item by item and saves again. Neither change is lost. |
| Someone else saved first, **same item** | A dialog shows *Theirs* and *Yours* for each clashing item. Nothing is overwritten until you choose. |
| Offline / API error | Changes are kept in this browser (they survive a refresh) and the error is explained. Use **Save now** or **Reload from GitHub** to try again. |
| Returning to the tab | If it has been open over 30 s, the app quietly checks for changes made on other devices. |
| `inventory.json` missing in the repo | Settings offers **Create inventory file** from the built-in defaults. |

**Backup:** *Settings → Export backup* downloads the current inventory as JSON. *Import backup* restores one. Items are matched by ID or by name, so "Kahlua" or "Cointreau" work, and unknown names are listed rather than guessed.

## Data model

```
data/catalogue.json   recipes + ingredient definitions (edit by hand, rarely)
data/inventory.json   shared availability (written by the app)
```

**`catalogue.json`** has three main parts:

- `ingredients`: generic recipe ingredients with stable IDs and aliases, e.g.
  `{"id": "coffee_liqueur", "name": "Coffee Liqueur", "aliases": ["Kahlua", "Kahlúa"]}`.
  Recipes only ever reference these, so a recipe says *Gin*, never *Beefeater*.
- `stockItems`: what's actually on the shelf, grouped as in your inventory list. Each one `provides` a generic ingredient, e.g.
  `{"id": "monkey_47", "name": "Monkey 47 Dry Gin", "provides": "gin"}`.
  A recipe needing *Gin* is makeable if **any** gin bottle is available.
- `cocktails`: one entry per cocktail. Each ingredient line has a `role`:
  - `required`: must be available.
  - `optional`: never blocks.
  - `garnish`: tracked and shown, never blocks.

  Amounts are `ml` (number) or `amount` (text, e.g. "2 dashes", "Rinse"). `status` is `standard` or `pending` (recipe not recorded yet; shown as *Recipe to confirm* and excluded from availability).

**`inventory.json`**:

```json
{ "schemaVersion": 1, "updatedAt": "2026-12-11T21:00:00Z",
  "items": [ { "id": "campari", "name": "Campari", "available": true, "quantity": "half bottle" } ],
  "ratings": { "negroni": 3, "daiquiri": 2 },
  "made": ["daiquiri", "negroni"] }
```

`ratings` holds each cocktail's star rating, 1 to 3 (no entry means no stars). Only the admin, meaning whoever is connected with the GitHub token, can set, change or clear a rating, from the stars in a recipe; clicking the current rating again, or **Clear**, removes it. Ratings sync like the inventory. On the menu, the **Rating** filter switches from the grouped menu to one flat list, best rated first.

`made` is the older yes/no star list, still written (as every rated cocktail) so older copies of the site keep working. A file that has `made` but no `ratings` is read as 2 stars for each listed cocktail.

Items also carry a `confirmed` flag, kept so older copies of the site keep working. The app no longer shows it.

### Naming and adding recipes

Names never carry adaptation notes (no "(adapted)"); how a drink differs from the original goes in its `notes`.

To add a cocktail, append an entry to `cocktails` in `data/catalogue.json` with `ingredients`, `method`, `glass`, `technique` and `"status": "standard"`. Commit, and Pages redeploys.

### Photos

Each cocktail has an `"image": null` field. Put a photo in `assets/photos/` (for example `negroni.webp`, ideally around 800×960 px) and set `"image": "assets/photos/negroni.webp"`. Cocktails without a photo show a line drawing of their glass, tinted with the drink's `color`.

### Adding a bottle or ingredient

1. Add the generic ingredient to `ingredients` if it's new, with a stable `id` and any aliases.
2. Add the bottle to `stockItems` with `provides` set to that ingredient's id.
3. Nothing else is needed. The app adds missing items to `inventory.json` (as unavailable) on the next save.

Never rename an existing `id`, because inventory history and backups refer to it. To merge or retire an item, list it under `mergedStock` (for example `"demerara_syrup": "simple_syrup"`). Old inventory files and backups are then folded into the surviving item automatically.

Simple and demerara syrup are a single shelf item, "Simple / Demerara Syrup". Recipes that taste better with demerara say so in their notes.

## Run locally

ES modules don't load from `file://`, so serve the folder:

```bash
python -m http.server 8000     # then open http://localhost:8000
```

The repository can't be detected on localhost, so enter owner and repository in Settings once.

## Tests

```bash
node --test tests/*.test.mjs                  # matching + sync logic (Node 18+), GitHub mocked
python -m http.server 8765 &                  # then, with Playwright installed:
node tests/e2e.mjs ./e2e-shots                # browser test: auth, save, conflict, reload, backup, mobile
```

The tests cover the catalogue against the agreed list (88 cocktails, no excluded ones), alias normalisation, required/optional/garnish logic, token handling (never stored in `localStorage` by default and never rendered), SHA-based saving, merge and conflict handling, persistence across reloads, backup import/export, and mobile layout at 390 px.

## Security notes

- No token is in the code or the repository, and none should ever be committed.
- The token lives in `sessionStorage` by default, so it is cleared when the tab closes. **Disconnect** wipes it immediately.
- It is only sent to `api.github.com`, enforced by a Content-Security-Policy that blocks other connections. Error messages are scrubbed of anything token-like.
- Give the token access to this one repository with *Contents* only. If it leaks, the worst case is edits to your cocktail repo. Revoke it on GitHub at any time.
- Fonts are self-hosted (SIL OFL, licences in `assets/fonts/`), so the site makes no third-party requests.
