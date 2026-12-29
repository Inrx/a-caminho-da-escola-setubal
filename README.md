# A Caminho da Escola: safer ways to school in Setúbal

A static website that finds the safest walking or cycling route to a school. When no safe route exists, it shows the dangerous streets, why they are dangerous and what could fix them.

It is built on the calculations in `notebook/setubal_safer_school_routes.py`. All routing runs in the visitor's browser, so there is no server code and no starting point is ever sent anywhere.

The page is in European Portuguese. The earlier English page is kept in `english-version/`, which is not published.

## Commands

| Task | Command |
|---|---|
| Preview locally | `npm run dev` |
| Run the tests | `npm test` |
| Deploy to Cloudflare Workers | `npm run deploy` |
| Deploy the redirect from the old address | `npx wrangler deploy -c redirect/wrangler.jsonc` |
| Rebuild the data from the notebook | `npm run data` |

## Deploy

Cloudflare Workers does not need a repository: `npm run deploy` uploads `public/` from this computer, after signing in to Cloudflare.
To publish on every push instead, connect this repository in the Cloudflare dashboard (Workers, Builds). There is no build command, and the deploy command is `npx wrangler deploy`.
The website's data is already in `public/data/`, so Cloudflare never runs the notebook.

## Data and credits

Streets, schools, buildings and crossings: © OpenStreetMap contributors, under the Open Database License (ODbL).
Terrain: Copernicus GLO-30.
Population: Meta and CIESIN high resolution population map.

## Files

- `notebook/` holds the marimo notebook with the original calculations.

- `build_data.py` runs the notebook (read-only) and writes `public/data/`.
- `public/router.js` holds the safety rules and the route search.
- `public/map.js` draws the map from our own data, with no tile provider.
- `public/app.js` holds the page and the explanations.
- `tests/` checks speeds, danger and trip times against the notebook's results.
- `public/escolas.html` is the summary page for all schools. `build_summary.mjs` calculates its numbers with the rules in `router.js`: residents within 10 or 20 minutes on foot, or 15 or 30 by bike, who have a safe route that takes less than 10% longer than the quickest one, both there and back (`MAX_DETOUR`). Longer detours do not count, because people tend to take the quickest way.
- The map on that page draws `public/data/areas.json`: the junctions within each time that have such a route both ways, joined by the calm streets between them and widened by 25 m, as in the isochrone notebook. `public/links.js` adds a line along the safe route wherever a part of the area is separate from the school.
- Schools with fewer than 200 residents within a given time get no percentage and do not count in the totals (`MIN_PEOPLE` in `router.js`).
- `public/metodologia.html` explains the data, rules, formulas, assumptions and limits. Its tables use `router.js` and `public/data/sensitivity.json` (written by `build_summary.mjs`), and `tests/methodology.test.mjs` fails if a number in its text no longer matches the code.
- `public/ask.js` writes the email to the city council, used by the calculator and by the priorities page. It only builds a `mailto:` link, so the site sends nothing. The council addresses are at the top of the file, with their source.
- `public/sobre.html` explains why the site exists and who made it.
- `public/prioridades.html` is the page for decision makers: what to change first around each school, in three phases (test, improve, build). `build_priorities.mjs` grows the works outwards from each school along people's quickest routes, up to 300 m of small streets first and 1,000 m next, then recalculates who has a safe and direct route with the same rules. It also compares this with fixing only main streets, and with typical speeds instead of the 85th percentile, because the best order depends on speeds nobody has measured yet.
- Clicking a line, a crossing or a street name on that page describes about 200 m of that street (or that crossing) and suggests changes for it. `public/stretch.js` collects the facts: speed, limit, slope, distance between buildings, crossings and lights.
- The measures on that page come from the Global Street Design Guide, Designing Streets for Kids and How to Implement Street Transformations (GDCI). Page numbers are the printed ones.
- `wrangler.jsonc` tells Cloudflare to serve `public/`.

## What the website adds to the notebook

These rules are choices, not measurements. They are marked `ASSUMED` in `router.js` or explained in `build_data.py`.

- **Streets are judged by the 85th percentile speed**, not the typical one, to be cautious with children. It is inferred, not measured: typical speed plus 8.3 km/h (`P85_ABOVE`), from the spread of 8 km/h the notebook assumes. Small streets become about 40 km/h and main streets with a 50 limit about 53, so almost no small street passes the 35 km/h rule. With typical speeds, 9 schools instead of 0 would have at least half of the people within 10 minutes on foot covered.
- **Pavements beside small streets are judged like the street.** The notebook does this only beside main streets. Without it, areas where volunteers drew the pavements as separate lines look safer, and parked cars on them are not in the data. It applies to paths within 12 m that run along the street (`beside_small` in `build_data.py`).
- **Walking uses a strict rule.** The notebook only had one for bikes. A safe walk uses the same car speed limits (35 km/h on small streets, 31 on main streets) and needs traffic lights within 30 m wherever it crosses a main street with cars above 33 km/h.
- **Up to 25 m in a row** on a fast street counts as getting across it on foot. The 25 m at each end of a trip are also excused.
- **Mapped crossings are recognised by their angle** to the main street, so they are not mistaken for sidewalks along it.
- **Routes end at the mapped school gate** (13 of 57 schools), or where they first reach the school grounds.
- **Roads above 60 km/h** get a separate path as the suggested fix, because humps do not suit that speed.
- **No pointless dodges.** When no route is safe, a route that leaves a fast street and rejoins it within 150 m stays on it instead, if the way round is at least 1.5 times longer no unprotected crossing is added and it stays less dangerous than the quickest route.
- **An unsafe route is never a real detour.** When no route is safe, the least dangerous one must take less than 10% longer than the quickest (`MAX_DETOUR`, shared with the schools summary). The extra time a family chooses only applies to fully safe routes.
- **When no route is safe**, an unprotected crossing counts as 150 m of quiet street (400 m if no crossing is mapped) when choosing the least dangerous one. This never appears as a score.
