# The app format, extended: drill-in screens

Every app is one page of feature cards you scroll down: parchment background, Rug Pull headings,
Lumios Typewriter body, square corners, each card with a 4px coloured top edge. That stays the home
screen. Some apps need a second level: one thing (a tune, a recording, a set) that has more to show
than a card can hold. For those, a **drill-in screen**:

- **Opens over the home screen**, full width. The home screen's app header hides.
- **A sticky bar at the top**: `‹ App name` on the left (back to home, same scroll position), nothing
  else unless the screen has one main action, which goes on the right. Tunes already does this with
  its tune page (`‹ Tunes`), and Studio with its player and tune page (`‹ Studio`).
- **Title in Rug Pull**, then one quiet line of facts (key · type · tuning).
- **Below it, the same cards** as home, smaller: a 2px top edge, no shadow. Cards hold what you act on
  (recordings, dots, history), in the order you reach for them.
- **One transport bar at the bottom** only where something plays (Studio's player). Nothing else is
  pinned.
- **Each drill-in has an address**: `#tune=<name or id>`. Back closes it; the address opens it. That is
  how the apps link to each other (Tunes ⇄ Studio, Tunes → Drone).
- **Levels show as tiles**: 🌱 Seed, 🌿 Sprout, 🌳 Rooted from `/levels.js`. Compact places use the
  emoji or the coloured dot; a tune's page uses the three as buttons.

## Apps that would use it
- **Tunes**: the tune page already is one; sets could open the same way.
- **Studio**: the player and the tune page.
- **Drone**: doesn't need one.
- Any app with a list of things that each have detail (a tunebook, a gig list) can adopt it with
  the same CSS: `.drill` for the bar and `.card.sub` for the cards inside.

## Same name, different tunes
One name often covers several tunes (Garfield's Blackberry Blossom, Farewell to Ireland, Lady of the
Lake). History cards carry an id of `name~variant` and a `variant` line: a few words on where that
tune sits in lineage and tradition ("Henry Reed's reel (Virginia)"). When a name has more than one
card, or your list has two tunes of that name, the top of the tune page shows them all, each with its
line, and you mark which one this is. The mark is saved on the tune (`variant`) in both apps and syncs.
