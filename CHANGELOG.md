# Changelog

## 1.14.38 — 2026-12-23

- Scraper: a post with markup nested thousands of levels deep no longer stops the run (the limit named in 1.14.37). In the text of a post, markup deeper than 200 levels is reduced to plain text, with a warning in the run log; the post and its neighbours are stored as usual. Posts on the saved pages reach 10 levels, so ordinary posts are untouched: 187 posts from 10 saved pages and all 10,047 stored posts turned back into HTML parse the same as before.
- Scraper: a post made of thousands of `<div>` lines no longer stops the run either. The scraper removed the closing tags before reading the text, so lines that stood side by side ended up inside one another.
- The library behind the first item, domutils 3, has a fixed version 4, but cheerio 1.2.0 (the latest) does not work with it. The update comes with a cheerio release that does.

## 1.14.37 — 2026-12-23

- Scraper: text typed inside a quote is stored exactly as written. The scraper decoded the quote and then parsed it as HTML a second time, so tags typed as text (`<b>`, `<div>`) were dropped from the stored quote, and a quote with a few thousand of them would stop every scraper run that read the post (found by a test, not on the forum). The quote is now inserted as plain text. A post that lost such text gets it back the next time the scraper reads its page.
- Dependencies: the scraper's HTML parser is updated past what cheerio 1.2.0 (the latest version) asks for, with npm `overrides`: parse5 7.3.0 to 8.1.1 and css-what 6.2.2 to 8.1.0. This covers CVE-2026-133245, CVE-2026-141399, CVE-2026-141400 and CVE-2026-141401. None of the four can be triggered by a forum post (the page is decoded as UTF-8, which cannot carry the characters the first one needs, and the selectors are written in the code), but parse5 8.1.1 also fixes slow parsing and a crash on deeply nested HTML. Parsed posts are the same: 187 posts from 10 saved forum pages and all 10,047 stored posts turned back into HTML. The overrides can go once cheerio itself requires these versions.
- Development: Vitest 4.1.11 to 4.1.12 (CVE-2026-112949 and CVE-2026-112950 in `@vitest/mocker`). It only runs the tests; the site and the scraper do not contain it.
- Known limit: real markup nested thousands of levels deep can still stop a run. The deepest post on the saved pages has 7 levels.

## 1.14.36 — 2026-12-22

- Marathon chart: the tooltip works with a mouse in a narrow window. At 720 px and below the chart switched to touch interaction by width alone, so in a half-screen desktop window or at 200 % zoom the "Sessions" view had no tooltip by hover, click or hold (the "Months" view did). The layout still follows the width; hover or long-press now follows the pointer. Phones keep the long-press sheet.
- Returning visits: likes and ratings of old posts no longer cost the full archive. The twice-daily full scan moves them on thousands of old posts, which used to make every returning reader download about 1.5 MB again. A new data file, `posts.vol.json` (about 25 KB on the wire with Brotli), holds the likes, ratings and avatars of the posts before the latest 250. It is asked for when the older posts of the reader's archive fail the `prefixHash` check of the small update, and is used only if the result then passes that check; otherwise (an old post was edited or removed, the file is missing or belongs to another run) the full archive is downloaded as before. It has 2.5 seconds to start and 2.5 seconds to arrive, so on a stalled or very slow link the full archive starts up to 5 seconds later than before. Small updates that pass the check, and a first visit whose copies agree, send the same requests as before. Known limits: the file holds one rating and one avatar per author, so if the data ever kept an author's old posts with different ratings the check would fail and the full download would return; and avatars, author names and image addresses are outside the hash, so a changed avatar of an old post may show later than its likes. Neither case occurs in the 953 data versions since 9 December.
- Feed search: each keystroke scans the archive with one case-insensitive expression instead of lower-casing every post. Matches are the same.
- Theme switch: the marathon chart no longer re-solves its label layout when the theme changes; only the colours change.
- Marathon chart, mouse: a click pins the tooltip, so the forum link in it can be reached. The tooltip follows the pointer, and on the way to the link it used to jump to another point. A pinned tooltip stays until a second click on its point, a click elsewhere, Esc, "close" or another widget's popup; an unpinned one says "click to pin". On a tablet a tap or a long press pins it at once. Esc also closes an unpinned one.
- First visit: until the whole archive has arrived the feed says "Loading the archive…" instead of the number of posts it has so far (132 instead of 5,461), the page row shows "…" for the total, and the activity chart (Russian version) appears together with the archive; it used to show the older days as days without posts. If the archive cannot be loaded, this stays until a later check brings it.
- Lightbox: the page behind an open image no longer scrolls.
- Pace chart on phones: where the value of the latest point has no spot free of the line, the line is cut around the digits; it used to run through them.
- A post whose only quote is empty no longer prints `[QUOTE]` (one post today); in the top list it shows its image.
- Dates of posts from another year carry the year in the card's hover title and in the top-list popup.
- Marathon chart: a milestone plate that finds no free spot sideways moves up or down instead of lying on the line. Today's chart is unchanged; it matters from about 340 reports.
- Feed freshness: a feed left one post behind by a CDN mismatch is now repaired also when the reader opens the site again later than 30 minutes, or returns to a tab that has not tried yet. The limit (1.14.32) counted from the mismatch itself, so such a reader never got the repair; it now counts from the first attempt of the tab. After those 30 minutes only the small update is used, never the full archive. A tab that already tried and then slept through the limit still waits for the next change on the forum, as before.
- Scraper: the full scan reads the thread from the newest page to the oldest. A post deleted by the forum during the scan moves the later posts one place back, and one live post could fall between two pages and be dropped until the next full scan. (The mirror case, a removed post put back during the scan, can now do the same; none of the 54 posts removed so far came back.) The pages are the same plus one: the first page is asked again at the end.
- Scraper: the posts stamp also covers the bankroll details of a report (balance before, result, rooms), so a manual `reextract` that corrects only those reaches readers with a stored archive. The first run with this version moves the stamp once.
- Tests: the marathon review tests wait for the load to settle before they hover (they failed at random on a busy machine).

## 1.14.35 — 2026-12-11

- Development and automation security updates. The Vite development server and the scraper’s HTTP dependency use patched versions. CI and scheduled scrapes now require Node.js 22.24.0 or later on the 22.x line.

## 1.14.34 — 2026-12-08

- Feed freshness, exact check: the scraper now also writes the time the posts last changed (`postsChangedAt`, the value `meta.json` already carries) into `posts.min.json` and `posts.recent.json`. Files written by one scraper run hold the same value and a later run a later one, so the reader no longer guesses from post counts whether an archive belongs to a `meta.json` and which of the two is newer. For stamped files this closes the limits listed for the feed-freshness fix in 1.14.32: a newer archive that arrives with an older `meta.json` is kept as it is and waits for its `meta.json` with no further downloads, so a just-removed newest post does not come back; a repair (small file or the one full download) is taken only when it is of the same run as the `meta.json` it comes with, and never from a run older than the archive already stored; an ordinary update never replaces the stored archive with one of an earlier run either (this can be offered when three runs fall into one CDN window): the newer `meta.json` is kept with the archive the reader already has, and the rest arrives by the repair; and a mismatch that post counts cannot show is now detected and repaired (the same number of posts with other likes, one post removed and one added, an older archive that is longer because posts were removed since). Readers that are already open ignore the new key; `prefixHash` and the post format are unchanged; with matching files the requests are the same as before. The stamp appears in GitHub's copy with the first scraper run after this release and in the site's own copy with the next code deploy; until then, and for a record cached before that, the count-based rule of 1.14.32 applies unchanged. Known limits: the stamp does not move for fields outside the posts hash (avatar, author name, message count), so two files with the same stamp can still differ there; the order of runs is the order of the scraper's clock, the same assumption the reader already makes when it compares two `meta.json`, and "never an earlier run" has no time limit, so if the data files were ever restored to an earlier state a reader would keep its newer archive until the next run that changes the posts; and a record stored before the stamp existed is judged by post counts, as before, until it is next replaced.

## 1.14.33 — 2026-12-08

- Marathon chart: the reuse added in 1.14.32 now applies to every data refresh that changes nothing the chart draws. In 1.14.32 it applied only when a refresh fell into the same 10-minute window as the previous rebuild, and the scraper publishes a data version every 14 minutes at the median, so about 9 refreshes in 10 still rebuilt the chart and closed an open tooltip; the 1.14.32 entry below overstates that part. Replaying the 600 data versions of 1-9 December as refreshes with an unchanged chart (test environment, all-time view): 534 of 599 rebuilt the chart and closed the tooltip before, 4 of 599 now. The chart is now rebuilt, and an open tooltip closes, only when the bankroll history changes, when a report leaves the 7-day or the 30-day window (each report does so once, about two rebuilds a day, also while the all-time view is shown) or when the calendar month changes in Warsaw. The week/month window moves at the first refresh after a report leaves it (in 1.14.32: up to 10 minutes plus one check later).

## 1.14.32 — 2026-12-08

- Feed freshness: a reader could be left with a feed that was one post behind, with no "new post" notice, until the next change on the forum. GitHub's CDN caches each data file for 5 minutes on its own, so a new `meta.json` could arrive together with an older `posts.min.json`; the pair was saved as current and every later check saw nothing new. Such a record is now marked and repaired on the next 2-minute check from the small `posts.recent.json` (about 50 KB), with one full download after 5.5 minutes if the small file cannot be applied; attempts stop after 30 minutes. Ordinary loads send the same requests as before. Known limits, both about posts the forum removed and both short-lived (until the newer `meta.json` arrives, a few minutes): the repair cannot tell "a new post arrived" from "the newest post was removed" when the CDN serves a newer archive with an older `meta.json`, so a just-removed newest post could reappear; and the one full download is taken as it comes, so if it meets an older consistent copy it can bring back a post removed from inside the recent window (the small-file repair cannot: it only appends). The first case does not arise from today's scraper, which never removes the newest stored post unless the same scan saw a newer one; none of the 11 removal commits in the data history removed the newest post.
- Faster small updates: the hash that verifies the cached archive before each small update gives the same output about 10 times faster in the browser (Chromium, 9,700 posts: 41 ms to 4 ms; about 170-210 ms to 17-23 ms at 4x CPU throttle).
- Marathon chart: a data refresh that changes nothing in the chart no longer re-solves its label layout. It used to run twice on a first visit (once for the quick start, again for the full archive) and once more on every such refresh; now once on a first visit and not at all on the refresh (counted in Chromium on desktop and phone layouts; the chart markup is unchanged). Two visible consequences: an open chart tooltip now stays open when a refresh arrives that does not change the chart (it used to close on every refresh, including the scraper's heartbeat; it still closes when the chart data changes), and the week/month window can lag by up to 10 minutes plus one check, about 12 minutes.
- Tests: the scraper's re-check of a report whose screenshot was added by a later edit is now covered (bankroll extraction is queued again, a report that already has a bankroll is left alone).

## 1.14.31 — 2026-12-04

- Fast page load: added a compact `posts.recent.json` bootstrap/delta slice (~41 KB Brotli / ~50 KB gzip — latest 250 posts + separate sidebar top posts + author count + `prefixHash`) synced on build and published by the scraper; cold visits fetch `meta.json` (preloaded) and `posts.recent.json` in parallel under a 2.5 s bootstrap budget to render the dashboard, charts, sidebar and page 1 immediately while hydrating the full 9,800+ post archive in the background.
- Stale-while-revalidate & delta updates: returning visitors with a stale IndexedDB/localStorage cache now render immediately and revalidate silently in the background; when GitHub raw is ahead within the 250-post recent window and `prefixHash` matches, both cold hydration and background refreshes delta-merge the ~50 KB gzipped `posts.recent.json` onto the base archive instead of downloading the 6.3 MB uncompressed `raw.githubusercontent.com/posts.min.json`. Deferred IndexedDB `put()` via `requestIdleCallback` (flushed on `pagehide`/`visibilitychange`).
- Rendering & bugfixes: eliminated the 1,400 ms `SOURCE_SETTLE_MS` cold-load wait when an `onFresher` listener is attached; localized above-the-fold GT topbar icon (`public/gt-icon.png`) and reused local `/favicon.png` for the Hero avatar with static cache headers in `vercel.json`; added `loading="lazy" decoding="async"` on post avatars and images; added weekly-bucket offset caching in `_warsawOffsetSec` (cutting cold `Intl` calls ~40×), stabilized `MarathonChart` across post-only hydrations, made `ActivityChart` desktop hover `dayMeta` lazy, and fixed a pre-existing `setSelected` `ReferenceError` on the desktop `ActivityChart` close button.

## 1.14.30 — 2026-11-23

- Caching & loading: moved multi-MB dataset caching to IndexedDB (`rpt_cache_db`) when available so Safari/Firefox (5 MiB `localStorage` limit) and Chrome (~10 MiB origin quota) no longer silently drop the cache or freeze on synchronous `JSON.stringify`; cleared stale `localStorage` entries after IndexedDB persistence and wiped IndexedDB on ErrorBoundary reset. Restricted `posts.json` fallback to HTTP 404, fixed `fetchJson` timeout race / abort-listener leak, preserved background fresher-source delivery when cache wins, and added `/data/meta.json` preload.
- Scraper & pipeline: added `AbortSignal.timeout` to Anthropic API and failure-alert webhook requests plus git command timeouts; guarded `translateText` network/JSON errors so optional translation glitches cannot discard new posts; avoided double-billing already-translated languages on partial failures; sorted multi-page `newPosts` chronologically before BR chain extraction and merge; persisted `brChecked = true` on `{"skip":true}` retry runs; synced updated `rating`/`images`/`videos`/`avatar` fields and reset `brChecked` when new screenshots are added; stamped `meta.json` in `translate` and `reextract` modes; fixed nested `blockquote` parsing, rating `0`/minus sign, and JSON fence stripping; emitted backward-compatible compact `posts.min.json` v2 (-570 KB UTF-8 / -82 KB gzip); separated overlapping 5-min and 12-hour cron schedules.
- Performance: accelerated `warsawParts`/`warsawDayKey` ~21× via UTC-hour offset caching; memoized `SessionMarathonChart` geometry and peak-callout solver, `PaceMiniChart` layout, `ActivityChart`, `SidebarTopList`, `FirstFundBanner`, and top-post/newest-post lists; removed infinite non-composited `background-position` repaints on Romeo post cards; stopped no-op 5.2 s 60fps `AnimatedValue` loops when `lastSeenBR === brVal`; rAF-throttled `FirstFundChip` and `SidebarTopList` pointer handlers; deferred feed search input; cached `Intl.DateTimeFormat` in `MonthlyMarathonChart`.
- UI, math & security: prevented internal scrolling in `ActivityChart` and `SidebarTopList` popups from dismissing them; added `Escape`/`onBlur`/data-change dismissal and URL protocol validation (`safeHttpUrl`, `noopener,noreferrer`, `referrerPolicy="no-referrer"`); fixed `.marathon-progress-inner` 721–980 px cascade, `.post-card`/`.pace-widget` tooltip/menu clipping, chart tooltip z-index above sticky chrome, and broken `.light html` selector; fixed `warsawParts`/`spansMultipleYears` non-finite `RangeError`, `reportedSessionTournaments` pre-cumulative MTT drop, trailing zero-MTT profit drop in `buildPaceSegments`, `brAfter === 0` falsy checks, `PostCard` revealed ignored-post clamp, `renderPostText` orphan `[/QUOTE]`, `SessionMarathonChart` rAF/touch/pathLen/cutoff consistency, and live 60 s `<FooterFreshness>` updates.

## 1.14.29 — 2026-11-17

- Marathon chart tooltip: opaque in both themes (it was a 72 % see-through panel, and in Chrome the chart's own labels printed through its text) and placed beside the point it describes instead of 100-180 px below it, over the dot. On phones it opens below the pinned header, so its date, result and bankroll are no longer hidden. The forum link in the desktop tooltip can now be clicked: the tooltip stays open while the pointer is on its bottom row.
- Dark theme: milestone and peak plates are a raised surface (lighter than the plot, with a clearer border), the plot panel and the grid are a little more visible, the dark outline under the line is softer. Dots lost their black rings and take the line's own green and red; minor dots are smaller.
- Milestone plates no longer lie on the line: a plate whose usual spot would cover the line slides aside and is joined to its point from its side edge (the best-day plate of 16 November covered the final climb of the line).
- The peak plate stands beside a record in the top-right corner (no spot there was ever accepted when the line reached the record in short steps, so the plate landed far away), docks to the best-day plate of the report just before a new record, and does not sit on the line while a free spot exists.
- Desktop: the step select moved into the title row and the plot is about 15 % taller. The card title is larger; the distance row is quieter than the months above it.
- Light theme: the line and its dots use the darker green and red of the light palette (the line used the dark theme's colours, 1.6:1 and 2.6:1 on the cream card).

## 1.14.28 — 2026-11-17

- Marathon chart, all-time view: when the record high is also the best day (as after 16 November), the gold "PEAK" plate now sits right beside the best-day plate, joined to it by a short connector. Before, the plate stood further left and its leader ran straight through the text of the best-day plate, on desktop and on phones.
- When the best-day plate belongs to the report just before a newer record, the leader of the "PEAK" plate passes behind that plate instead of across its text.

## 1.14.27 — 2026-11-16

- Marathon chart on phones, Week and Month: the START value reads "+526.7k$" like the step labels beside it (since 1.14.26 it was upper-cased to "+526.7K$").
- Tests only, from the audit of the assembled review stack: a session bar that absorbs two reports sums both results; the tooltip of a two-report dot; the chart's accessible label counts only the reports of the period; the narrow single-tick zoom of Week and Month; the small peak dot next to the latest point; the order of fallback data sources; no work on a payload that arrives after the page is gone; the pace label helpers; "1 post" / "2 posts". The page-chrome tests no longer depend on their order, and the widget-label check pins its flat-total reports on the frozen archive.

## 1.14.26 — 2026-11-16

- Marathon chart, Week and Month: the line now starts at the bankroll before the first report of the period (the START point), so the first report's own result is drawn, and labelled when there is room. Before, the chart began at the first report: the START label sat on that report's point and its result was missing, so in a three-report week START +526.7k followed by −11.7k and +11.9k did not add up to the current profit. On phones the START value moves to the second line so the first report's label fits beside it more often.
- The vertical scale of Week and Month now includes the START level, so a period that opens far from where it trades afterwards uses less of the chart height for its own reports.
- The START point's tooltip says it is the balance before the period, not a report. In chart tooltips the line for the marathon total reads "MTTs total" so it is not confused with the count inside a merged dot.
- When the latest point sits right next to the peak, the peak keeps a small gold dot of its own instead of losing its marker.

## 1.14.25 — 2026-11-16

- Phones: the "last post" time in the page header is no longer cut off at 320-390 px in any language; it moves to its own line.
- The pinned progress block is solid, so the feed no longer shows through it while scrolling. Chart tooltips are opaque in both themes.
- Clicking or tapping a filter, the sort or the per-page select that sits just under the pinned header no longer jerks the page by a few pixels. Keyboard and assistive-technology focus still scrolls the control clear of the pinned header.
- Feed counters use a thousands separator ("5 159 постов", "1–20 из 5 159").
- The phone "…" menu closes on Esc, on a tap outside and when focus leaves it. The image viewer takes focus when it opens, keeps Tab inside and returns focus to the image that opened it.

## 1.14.24 — 2026-11-16

- Marathon chart, Week and Month: the START label no longer carries a false "$100k" note, and it is readable in the light theme.
- The peak plate sits next to the peak again (the leader line was up to 150 px long) and the peak and the latest point are distinct markers; in Week and Month the plate says "МАКС" when the window's high is not the all-time record. The money value on the plate is no longer upper-cased ("$537k").
- The tooltip of a merged dot sums the rooms and the tournaments of all its reports instead of showing the last report only.
- Phones: the all-time axis shows as many month labels as fit (МАР МАЙ ИЮЛ СЕН НОЯ), and touching the chart no longer logs a console error.

## 1.14.23 — 2026-11-16

- First load no longer waits for the slower copy of the data: the page shows the first complete source right away (it could wait 8-10 s on a phone, and even on a fast desktop when GitHub was slow). A newer copy with a new post or bankroll report arrives in the background and appears without a reload.
- The site no longer downloads the dataset twice on a cold visit, and an open tab no longer re-downloads the whole dataset (1.5-6.6 MB) every time only like counts changed. New posts and bankroll reports still arrive within one poll; like counts can lag until the next site deploy (a few hours).

## 1.14.22 — 2026-11-16

- Pace chart: the value of the latest point sits next to its own dot instead of the previous one and is no longer crossed by the line (a dense 1k step on narrow phones is still tight).
- Tournaments per session: a bar that includes an earlier report without its own count now shows the combined result and says how many reports it covers.
- With fewer than two reports in the chosen week or month the pace widget and the header tempo say "too few reports" instead of extrapolating from a single session.

## 1.14.21 — 2026-11-16

- Activity chart: Week, Month and All are real calendar days (Warsaw time), so a day without posts shows as an empty slot instead of disappearing; bars are clearly visible in both themes and dates read "17 окт" instead of "10-17".
- Top lists: an image-only post says "📷 изображение" on phones too, and a period without posts says so instead of silently showing the all-time list.
- Images of the hidden desktop sidebar are no longer downloaded on phones and tablets (about 0.5 MB saved per visit).

## 1.14.20 — 2026-11-16

- Scraper: a forum post that its author really shortened is no longer frozen at the old text. The shorter body is accepted once the same text has been seen in three separate runs (a one-off broken page is still refused; a blanked post keeps its old text).
- Scraper: forum page requests have a 30 s timeout and up to three attempts with a short pause for 5xx, 429 and network errors, so a single forum hiccup no longer kills a run or a full scan.
- Comments about how often the scraper runs match the measured cadence.

## 1.14.19 — 2026-11-16

- Tests no longer depend on numbers that the scraper keeps changing (`npm run check` had been red on main since 31 October because one test pinned a count from the live data). Exact figures are checked on a frozen snapshot; the live data is checked for invariants only.
- CI now also runs once a day on main, so a data-driven failure is noticed within a day instead of on the next code change.
- New tests cover how an interrupted in-page jump settles (cancel on touch, pointer or key input, detached target, snap cap, timeout, listener cleanup).

## 1.14.18 — 2026-10-22

- Light theme: the placeholder text of the feed search and the add-author field is readable (4.5:1+ instead of 3.4:1).

## 1.14.17 — 2026-10-19

- WebKit: numeric filters now finish focus scrolling after selecting their value, so keyboard focus stays visible even with smooth page scrolling enabled.

## 1.14.16 — 2026-10-19

- Keyboard focus stays below the pinned header, with no extra scrolling in fixed menus or tooltips.
- Feed and activity-day jumps finish at the requested post even when WebKit interrupts smooth scrolling while images load. User input cancels the adjustment.
- Numeric filters keep their value selection while remaining visible during keyboard navigation in WebKit.

## 1.14.15 — 2026-10-19

- Light theme: the remaining text below readable contrast is fixed (the "last" session chip, the partial pace labels, phone Y-axis labels, the sidebar top-posts period buttons and the footer version tags); the activity chart's period buttons are real classes with the deeper red in light.
- The dark theme is unchanged.

## 1.14.14 — 2026-10-19

- Scraper: a persistent Anthropic API refusal (invalid key, no credit) now raises a GitHub warning annotation once per run instead of staying silent; the README explains how to recover a given-up bankroll session.
- On a cold load, when two data sources are equally fresh, the one with the newer scraper heartbeat wins, so the footer shows the true last-run time.
- A failed refresh over a loaded dashboard shows a small dismissible strip with Retry instead of replacing the whole page with an error screen.

## 1.14.13 — 2026-10-19

- Numbers that are not finite in a bankroll report (for example 1e999) no longer draw NaN charts or print "Infinity"; a count below one tournament counts as no data.
- A bust state (BR 0) no longer prints a stray "0" at the top of the page.
- The trusted-total tie case now settles by the reported session counts instead of always preferring the later report.

## 1.14.12 — 2026-10-19

- Jumps inside the page (day rows, the "N new posts" bubble, pagination) now land below the pinned header on desktop and phones instead of hiding the top of the target post.
- On phones held sideways only the top bar stays pinned; the progress bar scrolls away so the header no longer takes more than a third of the screen.

## 1.14.11 — 2026-10-19

- Light theme: ratings, likes and the chart pills now reach readable contrast; the period pills, filter pill, hero badge and the active page / mobile menu buttons use a deeper red that carries white text; resting feed actions, the hourly-rate hint and the empty pace card are readable.
- The dark theme is unchanged (checked pixel by pixel at four widths).

## 1.14.10 — 2026-10-19

- Monthly distances no longer inflate when one cumulative total is too low (same trusted-run rule the pace widgets use); real-data months are identical.
- The pace split can no longer freeze the page on an absurd per-session count; a malformed (non-object) bankroll-history row no longer crashes the app.
- The English projection unit reads "MTT" for exactly one tournament; the monthly chart cannot throw on a bad language tag; a zero bankroll no longer shows a stale number next to a different profit.

## 1.14.9 — 2026-10-19

- One definition of "MTT per session" everywhere (sidebar, mobile strip, week/month stats, session chart): sessions with a counted tournament total. The all-time figure moves from 215 to 219.
- Pace widget: a week or month with no reports shows an empty card instead of disappearing; rates read "$/MTT" in English and Spanish; Russian projection unit declines correctly; the trend note says "completed steps only"; the tail step never repeats the previous step's label; the tempo counter no longer jumps back mid-animation.
- Monthly chart keeps the selected month through background refreshes and shows an accurate message for empty windows.
- Footer dates are zero-padded; Spanish dates read "7 de abril".
- One bad cumulative total or a report without a bankroll no longer distorts the pace numbers or the hero.

## 1.14.8 — 2026-10-19

- Money is formatted correctly at any size: exact amounts group every thousand (1 234 567$), compact labels switch to millions ($1.23M, never "1000.0k"), including chart axes, the peak badge and milestone labels.
- The monthly chart's Y axis sizes its gutter to the longest label.
- Month labels and date tags get a short year once the shown range crosses a calendar year (MAR 26 ... MAR 27), so months no longer repeat ambiguously.

## 1.14.7 — 2026-10-19

- Tooltips and labels stay inside the screen and their cards: the phone long-press tooltip no longer loses its date header, the "tournaments per session" tooltip no longer sticks out of the card, and the activity and top-posts popups are placed again once their images load.
- The PEAK badge never covers a milestone plate, and the pace chart's value labels no longer collide with the axis labels.

## 1.14.6 — 2026-10-19

- On phones the top bar and progress bar stay pinned while you scroll again; the "N new posts" bubble sits just below them.
- Tablets and narrow windows (721-980 px) get the stat strip and the top-liked posts list instead of losing them.
- Light theme: key numbers, rates and chart tooltips reach readable contrast, hidden chart dots stay hidden, the active page button and the top-posts period pill keep their red fill.
- The image viewer stays inside the screen on very wide displays and opens above hover popups.

## 1.14.5 — 2026-10-19

- Ignored authors are hidden everywhere the same way: feed, chart hover tooltip, expanded day lists and top-author picks; matching ignores case and surrounding spaces.
- Rows in the expanded day list on desktop now open the post (switching feed page); a post hidden by your filters opens on the forum instead of doing nothing.

## 1.14.4 — 2026-10-19

- Feed: a search or filter that leaves 21-40 results opens page 1 (it used to jump to page 2); starring or ignoring a post keeps your page.
- Auto-refresh no longer drags you back to the saved reading position; the position is restored once, on load.
- Switching language from a deep page lands on a valid page instead of an empty feed.
- The "N new posts" bubble counts only posts your current filters actually show, and hides when there are none.

## 1.14.3 — 2026-10-19

- The page no longer goes blank when the browser blocks site data or a saved setting is corrupt; a friendly error screen with Reload and Reset-settings buttons catches any other crash.
- Favourites, ignore list and filters no longer get overwritten by an older open tab; changes made in one tab now reach the others.
- Loading is bounded: a stalled download times out, a fresher source is no longer cut off after 1.4 s (waits up to 8 s), and a hung mirror no longer delays every returning visit.
- The footer's "scraper ran" time follows scraper heartbeat commits; a cache stamped by a clock that was ahead (or holding invalid data) is ignored.
- "Retry" on the error screen shows the loader instead of an empty dashboard; Google Fonts no longer block the first paint.

## 1.14.2 — 2026-10-19

- Scraper: only the exact `Romeopro` account counts as the marathon author; look-alike nicks can no longer set the day, bankroll or BR history.
- "Day N" is read only from the start of the author's own post (quotes ignored).
- A bankroll session is no longer dropped after API outages: 429/5xx/network errors do not use up the retry budget, and giving up now flags the post and turns the run red.
- `reextract` aborts before wiping anything when the API key is missing and writes nothing if extraction fails; model output is validated before it reaches the history.
- Edited forum posts now update the stored text; a full scan removes posts deleted on the forum (capped at 50 or 1%, never Romeo's own); a page that parses to zero posts fails the run instead of stamping a fresh heartbeat.
- Embedded videos are limited to https players from an allow-list, checked by both scraper and page.

## 1.14.1 — 2026-10-19

- The deploy ignore step now builds when the last deployed commit is unknown and counts deleted or renamed files, so a code change can no longer be skipped as "data only".
- `robots.txt` has real line breaks (it contained a literal `\n`).
- The scraper workflow passes the optional alert secrets through; nothing changes until they are set.
- New tests pin Warsaw time conversion across the 2026-10-25 DST change, the footer "today" logic and the Y-axis gutter width.

## 1.14.0 — 2026-10-04

- Faster feed loading, cache reuse and chart rendering; author counts are indexed once per archive update.
- Improved responsive layouts, long-link wrapping and reduced-motion behavior.
- Activity bars cover the full marathon; dense May markers keep important turns and complete session tooltips readable.
- Pace chart steps: 1k, 2k, 5k or 10k MTT. Marathon charts switch between sessions and calendar months, with monthly and cumulative MTT distance.
- Pace trend values appear in a legend above the plot.
- Removed BR-update/session counts and the footer's interface date; session-MTT averages are blue and the footer credits the author.
- FirstFund banner updated to $100M.
- Includes PR #88 and PR #89.

## 1.13.11 — 2026-09-03

- Pace titles and pills use loaded Inter weight 700, avoiding synthetic bold.

## 1.13.10 — 2026-09-03

- Tempo values and session-profit tooltips use loaded Roboto Mono weight 700.

## 1.13.9 — 2026-09-03

- Progress and rate chips use loaded weight 700; crowded mobile dots no longer touch.

## 1.13.8 — 2026-09-03

- Loaded Roboto Mono 600/700 and Inter 800; capped monospace weights at 700.
- Updated label-width estimates and hover date plates to fit the larger chart fonts.
- Thinned overlapping minor dots and disabled cluster fans under the six-session cap.

## 1.13.7 — 2026-09-03

- Pace charts leave space for partial-tail ticks.
- Larger, brighter chart text uses loaded weights without blurry shadows; minor dots are brighter.

## 1.13.5 — 2026-09-02

- Scraper syncs with main before reading data, preventing stale in-memory overwrites.
- Content-based `postsChangedAt` covers rating, image and date edits; no-op polls avoid redundant renders.
- Removed unused code and CSS, including the unreachable tooltip cap.
- Added CI permissions/concurrency and corrected workflow ignores and freshness/check documentation.

## 1.13.4 — 2026-09-02

- Fixed hook order when revealing ignored posts, preventing blank-page crashes.
- Restored visible session dots; minor dots are muted and rings appear on hover.
- Session and period MTT averages follow the cumulative-first rule used by pace and hero counters.
- Trend lines span the plot while fitting completed chunks only.
- Removed the current-date X-axis subtitle; hover tags show dates.

## 1.13.3 — 2026-08-20

- Month labels centre on each month's span; boundary ticks stay at its first session.

## 1.13.2 — 2026-08-20

- Every session group has a dot, with smaller minor dots that grow on hover.
- Both grouping passes cap markers at six sessions.
- Tighter marker spacing retains a quiet zone around the latest point.
- Overlapping minor dots are thinned; tooltips and totals still cover all sessions.

## 1.13.1 — 2026-08-20

- Hovered marathon points have an anchor coloured by profit, halo, crosshair and axis date tag.
- MTT charts for each session gained sparse date ticks and a highlighted per-day tooltip with volume, average deviation and profit.
- The latest session's gold value moved to a labelled header chip.

## 1.13.0 — 2026-08-20

- Marathon tooltips show BR and cumulative MTT; desktop hovering works across the plot with stable anchors and closes on exit.
- Peak callouts avoid smaller milestone plates.
- Week/month charts zoom to the visible BR range; labels stop overlapping and dense-tail X spacing follows MTT.
- Grouped tooltips show every session in the merged point.
- Pace, chart and hero MTT counters share cumulative totals.
- Added MTT bars for each session with an average guide and chip for the latest value, using the shared period filter.
- English and Spanish hide Russian-only controls, search translations, localize dates, registration details and ratings, and update HTML language; ignore no longer silently hides posts.
- Improved light-theme contrast across charts, tooltips, progress, banners and footer freshness.
- Lightbox dialog supports Escape; images/activity bars support keyboards, profile menus close on Escape, and scrolling respects reduced motion.
- Likes and translation updates reach open tabs; cold loads avoid duplicate post downloads.
- Missing assets/data return 404; footer dates use Warsaw time and freshness matches scraper cadence.
- Scraper reports failed pushes, retries after rebase and safely passes commit messages; updated undici/postcss and removed stale branches.

## 1.12.0 — 2026-07-02

- BR updates are tracked separately from marathon days; pace trends fit completed MTT chunks.
- Added Day/BR/MTT/duplicate integrity checks, versioned caches and tested data helpers.

## 1.11.0 — 2026-05-23

- Cleaner dollars earned per tournament chart uses a green trend and 2k-MTT points; partial chunks are muted and the graph starts at zero.
- Narrow layouts keep BR and profit readable without the stats rail.
- Restored GipsyTeam avatars and Romeo's avatar favicon.

## 1.10.0 — 2026-05-15

- Moved forum activity below the feed.

## 1.9.0 — 2026-05-09

- Refreshed Romeo's posts, separated author/thread stats from BR, and added a cleaner $10M progress widget and avatar favicon.
- Marathon labels mark milestones, major wins/losses, start, peak and latest point.
- Larger mobile charts use the actual BR scale without horizontal scrolling.
- Dense streaks group into readable markers with full session tooltips; smaller halos and clamped labels improve clarity.
- Removed the mobile bottom bar and gave charts more vertical room.
- Added chart, tooltip, activity-edge and forum-stat coverage; verified scraping and deployment.

## 1.8.0 — 2026-04-19

- Hover popups stay beside their anchors and coordinate so only one remains open; MTT uses a neutral spade icon.
- Extracted translations, persistence/data hooks and scraper translation logic.
- Loader chooses the freshest source and retains cache over older network data; local dev/build sync public JSON.
- Fixed chart hook order for retry/empty transitions.
- Added test/watch/check commands and CI for builds and tests; scraper uses clean installs, concurrency, timeouts and manual translation.
- Added tests for source freshness, cache and JSON fallback, locale time and BR deduplication coverage, and tests for translations, hooks, popups, polling and scraper helpers.
- App tests cover retry, language switching and filters.

## 1.4.0 — 2026-04-09

- New-post notifications jump to the first addition.
- Sidebar quotes appear inline; screenshot BR is exact and API failures retry.
- Smaller compact payloads retain full text and correctly ordered avatars; added local caching with a short TTL and render optimizations.
- Scraper uses pacing, parallel HEAD checks and early exits; pulls before pushes to avoid update conflicts.
- Chart sizing/ticks fit the first screen; tooltips close on outside clicks.
- Removed quoted images from posts/sidebar/popups, retained reply context and resynced stale images.

## 1.3.0 — 2026-04-08

- Refactored the app with a light theme, animated BR, full texts, room icons, image previews and mobile stats.
- Added scheduled scraping and screenshot BR recognition through Claude Vision.

## 1.2.0 — 2026-04-07

- Animated marathon chart and mobile layout.

## 1.1.0 — 2026-04-06

- Daily activity, top-10 posts and automatic refresh.

## 1.0.0 — 2026-04-05

- Initial feed, quotes, pagination, marathon chart, favorites and filters.
