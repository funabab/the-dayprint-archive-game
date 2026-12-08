<p align="center">
  <img src="docs/emblem.webp" width="140" alt="A torn photograph under a magnifying glass">
</p>

<h1 align="center">The Dayprint Archive</h1>

<p align="center">
  A daily photo-restoration game for Reddit, built on Devvit Web.<br>
  One damaged historical photograph a day. Restore it, then say which year it is from.
</p>

<p align="center">
  <a href="https://www.reddit.com/r/DayprintArchive/">Play on r/DayprintArchive</a>
  ·
  <a href="#how-a-print-plays">How it plays</a>
  ·
  <a href="#tools">Tools</a>
  ·
  <a href="#editions">Editions</a>
  ·
  <a href="#development">Development</a>
</p>

<p align="center">
  <img src="docs/gameplay.gif" width="760" alt="Gameplay: a torn print is tilted under the lamp, its work order is written, the tear is rejoined, a scratch is retouched, the tone is recovered, and the result is compared with the archive original">
</p>

Each day a post brings one damaged historical photograph from that date. Nobody tells you what it shows, which year it is from, or what is wrong with it. You examine it on a small 3D workbench, write its work order, restore it, and say which year it was taken. When the print is filed, the game shows the archive original, what happened that day, and a link to the holding institution.

| | |
| --- | --- |
| **367 photographs** | One for every date of the year, 1857 to 2006, from public collections |
| **Six kinds of work** | Tears, dust, scratches, faded tone, colour casts, and colour studies from documented evidence |
| **Sealed answers** | The year and title never reach the browser until the print is filed |
| **Daily play** | Streaks, a grade distribution per print, share and comment, practice on past prints |

## How a print plays

1. **Examine.** Tilt the print under the lamp, use the loupe, and tap the note tag on its corner to read what came in with it.
2. **Write the work order.** Tick the faults you found, in the order you will treat them. Each missed fault and each fault that is not there costs a star. Missed faults are added to the end of the order, and the order is binding.
3. **Treat and submit.** Each fault has its own tool. Each step you submit is graded 0–3 stars and is final.
4. **Date it.** Say which year the print is from: within a year is three stars, within five is two, within fifteen is one.

On the work order you can choose to **work blind**: the gauges and readouts stay off the bench, and the filed result carries a "Worked blind" stamp.

The grade for the print is the average of the work order, the treatment steps and the dating. The year and the title stay hidden in the post title, the feed card, the archive drawer and the share text until you have filed the print.

Order has real consequences in the pixel pipeline, not a scripted rule. For example:

- Retouching across an open tear leaves a ridge.
- Healing from a dusty source copies the dust.
- Correcting the cast after colourizing shifts the tint.

Every step is graded on the print as it looks, not on a formula, and the final inspection grades retouching, tone, colour balance and colour study again on the finished print. An order that spoils the picture loses stars; any order that reaches the same picture keeps them. The order itself is never graded by rule.

## Tools

The tools lie on cloth rolls on the desk beside the print. Tap one to pick it up, and tap it again to put it down. Controls for the tool in hand sit on a short wooden strip at the bottom centre. With the glove on there are no controls, and the glove follows your pointer over the print: drag to tilt the print (it settles flat when you let go). The two pieces of a torn print tilt separately until they are rejoined. A note tag on the print's corner opens the note that came in with it. The work order opens from a button and is hidden otherwise.

| | Tool | Fault | What you do |
| --- | --- | --- | --- |
| <img src="docs/tools/glove.png" height="36" alt=""> | Glove | | Drag to tilt the print under the lamp. It settles flat when you let go. |
| <img src="docs/tools/loupe.png" height="36" alt=""> | Loupe | | Magnify a spot to tell loose dust from marks in the emulsion. |
| <img src="docs/tools/tweezers.png" height="36" alt=""> | Tweezers | Torn print | Drag the loose piece, pin one feature, swing until a second feature lines up. Seats magnetically when close. |
| <img src="docs/tools/bulb.png" height="36" alt=""> <img src="docs/tools/brush.png" height="36" alt=""> | Air bulb / soft brush | Loose dust | Puff flecks off. Tilting the print shows their shadows. Marks that don't move are in the emulsion. The brush is faster but scuffs. |
| <img src="docs/tools/pen.png" height="36" alt=""> | Retouch pen | Scratches, fixed specks | Tap clean texture beside the damage, then paint over it. The source keeps its distance from the pen across strokes until you pick a new one. |
| <img src="docs/tools/levels.png" height="36" alt=""> | Levels | Faded tone | Slide the black, mid and white markers under the histogram in to the ends of the hill. Bars outside the markers turn red: that detail is clipped. |
| <img src="docs/tools/balance.png" height="36" alt=""> | Balance | Colour cast | Drag the puck until the grey control patch reads neutral. |
| <img src="docs/tools/tint.png" height="36" alt=""> | Tint brush | Colourization | Paint only where a document records the colour. Each region cites its evidence. Areas with no colour record are marked unknown and should stay untinted. |

## Editions

There is a print for every day of the year, leap day included: 367 photographs for 366 dates (December 7 has two and alternates by year). Each one was taken on that month and day, between 1857 and 2006, and comes from a public collection that records it as public domain, CC0 or free of known restrictions. Sources include the Library of Congress, the U.S. National Archives, NASA, the Rijksmuseum, the Bibliothèque nationale de France (Agence Rol, Agence Meurisse), the Dutch National Archives and other European archives reached through Europeana and Wikimedia Commons. The result screen of each print names its photographer or collection and links to the holding institution's record.

All damage on the working copy is generated by the game from a seeded recipe. The source images are not altered.

Three prints are hand-authored with their own damage and evidence: the USS Arizona (December 7, 1941), Earth from Apollo 17 (December 7, 1972) and the first flight at Kitty Hawk (December 17, 1903). The colour of the Wright Flyer's wings comes from the surviving aircraft at the Smithsonian National Air and Space Museum: unbleached muslin. Regions with no colour record, such as the sky and the clothing, are marked as unknown.

### Keeping the answer sealed

The browser never receives a print's year, title, caption or credit before the player files it. Public files are named by an opaque id and hold only the picture, the damage recipe, the month and day, and a description for screen readers. The record lives in server-only code, and the server works out the dating stars itself.

### Edition pipeline

`tools/editions/` holds the records (`data/01.json` to `data/12.json`, plus `handmade/`) and the scripts that build them into `public/editions/`, `src/shared/catalog.ts` and `src/server/core/sealed.ts`:

```bash
python3 tools/editions/build.py    # rebuild every print, the catalogue and the sealed records
python3 tools/editions/gaps.py     # list dates with no print
python3 tools/editions/review.py   # contact sheet of every print for review
```

The downloaded source images (`tools/editions/cache/`) and the review sheet are not in the repository.

## Community features

- One filed result per user per post, stored in Redis (first result wins).
- Daily streaks, counted in UTC days.
- Grade distribution for each print.
- Share sheet, plus an optional "Comment my score" button. The comment is made only when the player presses it, as a reply under one stickied results comment on the post. If that comment cannot be made and stickied, nothing is posted.
- A daily print left half-way reopens at the step you were on, with the print as you left it.
- Practice replays of past editions, which don't affect the streak.
- A Tool lab with one practice sheet per tool.

## Development

```bash
npm install
npm run local        # browser preview at http://localhost:5199/game.html (no Reddit needed)
npm run type-check   # tsc --build
npm run lint
npm run build
npm run dev          # devvit playtest (uploads to a test subreddit)
```

On Reddit everything a player keeps is in Redis, and every key that carries a player's id expires 30 days after it was last written: results, streaks, stats, settings (intro seen, sound mode), practice bests and the filed print. The webview's address changes with each app version, so browser storage is not relied on there. The local preview falls back to localStorage for all of these. Useful URLs:

- `game.html?edition=lab-tear` (also `lab-dust`, `lab-heal`, `lab-tone`, `lab-cast`, `lab-colorize`): test a single tool.
- `game.html?day=2026-12-17`: play the print for a date.
- `splash.html`: the inline feed card.

### Server

- `GET /api/init`, `POST /api/result`, `POST /api/draft`, `POST /api/reveal`, `POST /api/prefs`, `GET`/`POST /api/print`, `POST /api/comment` (`src/server/routes/api.ts`).
- A scheduler task posts each day's edition at 00:05 UTC. A Redis NX key stops a retried run from posting twice.
- Moderator menu items: "post today's print" and "post an edition".
- The app also posts once on install.

### 3D assets

The tools and desk props in `public/models/` are low-poly models made in Blender and exported as GLB. Every tool has a model, including the cotton glove (inspect), the step wedge (levels) and the colour dial (balance), because the models on the desk are the tool menu. Tools are authored with the grip at the origin and the working tip at +Y, so the game can put the tip exactly under the pointer. In three.js they use toon materials, with a shadow-mapped sun and painted window light on the desk. Shafts of window light and drifting dust are drawn over the desk. All sound is synthesized with WebAudio at runtime, including the background music (soft keys over a pad, varied each bar); the game ships no audio files. The sound button steps through music and effects, effects only, and off.

## Credits and licences

- Photographs: public-domain and CC0 images from the collections named under Editions. Each result screen credits the print and links to its record.
- Fonts: [Patrick Hand](https://fonts.google.com/specimen/Patrick+Hand) and [Lilita One](https://fonts.google.com/specimen/Lilita+One) (SIL Open Font License 1.1), and [Special Elite](https://fonts.google.com/specimen/Special+Elite) (Apache License 2.0).
- Code: see `LICENSE`.

The full licence texts and copyright notices for the fonts are in `public/fonts/`.

## Reporting a problem

If a print is wrong, offensive or miscredited, or the game misbehaves, [message the moderators of r/DayprintArchive](https://www.reddit.com/message/compose?to=r/DayprintArchive). The same link is in the game under How to play.
