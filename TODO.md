# TODO

## Before announcing

- [ ] Run it in a real Gladys 5.3.2+: devices, values, units (m³/s), status,
      both buttons, the location consent.
- [ ] Check the CI, then run the store validator once the image is published
      (until then its only error is `docker_image` not pullable from GHCR).
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic to publish in the store.

## To confirm

- [ ] No update schedule nor rate limit is published. Seen on 2027-01-01: the
      value of the day exists in the afternoon (flag 108, day incomplete).
- [ ] The dataset page on avoindata.suomi.fi refuses robots (403) and was not
      read; the licence comes from the page of Syke (and a search result of the
      dataset page that says the same).
- [ ] An ice thickness of 0 with flag 41 (total thickness, 1,485 rows since the
      start of the table) is read as "0 measured, no ice at this point".

## Ideas

- Snow depth on the ice (flag 37), freeze-up and break-up dates
  (`JaatJaanlahto`), snow water equivalent.
- Keywords for the store (none in the manifest): lake, river, ice, Finland,
  järvi, jää, vedenkorkeus, Syke.

## Decisions

- **Version** 0.1.0 set by hand for the first milestone; then the Release
  workflow only.
- **Interface 1.3** (OData v3, GET, JSON). 1.1, 1.2 and 1.3 answer with the
  same tables; 1.0 answers 500, 2.0 does not exist. Pages of 500 rows at most
  and a filter of 100 nodes at most (19 points pass, 20 do not): 15 points per
  call.
- **Terms**: CC BY 4.0, credit the licensor and the data; no indemnification,
  no registration, no obligation to contact anyone.
- **No logo**: Syke reserves its logo for the press and its partners
  ("Commercial use is prohibited"). Neutral cover, drawn by `scripts/cover.mjs`.
  No brand in the store name, the devices and the features (a test checks it).
- **One device per point**: in the source a point (`Paikka_Id`) measures one
  quantity; the numbers of the same place differ from one quantity to the other
  and nothing links them reliably. So no grouping by lake.
  External id `point:<Paikka_Id>`.
- **Numbers only in the configuration**: the names of the points hold commas
  ("Saimaa, Lauritsala") and one lake has many points. The button finds them.
- **Height systems**: gauge value + `Tasokorjaus` (the rule given by the
  interface), N2000 first. One feature per system: two systems are never mixed
  in one history. Without an answer of `VedenkTasoTieto` a level is not
  published; with an answer that has no system (70 of 950 points), local zero.
  A known system is only replaced by itself or a better one. An answer without
  any system looks like an answer with a hole: the local zero is taken after a
  second one, a day later at least (the level waits meanwhile).
  Checked by hand: Saimaa 7621 cm, Näsijärvi 9572 cm N2000.
- **Ice: not one value per day**, as the lot brief said, but about three per
  month (10th, 20th, 30th), entered up to 2 days later: current for 14 days,
  asked for over 20 days, read once a day.
- **Ice too weak (flag 43)**: the source writes 0 (checked: no other value in
  the whole table), but it means "there is ice". **Accepted exception to the rule
  "a text is never published as the measurement 0"**: Gladys cannot erase a
  value, so publishing nothing would leave an older, thicker value to the
  scenes (and for up to 48 hours on the dashboard), the dangerous side. In
  return, 0 must not read as "no ice": the name of the feature and the name of
  the device give both meanings (Gladys shows the name of the device when a
  feature is the only one of its type, `front/src/utils/device.js`), the text
  says "ice present, too weak to be measured" or "measured: no ice at this
  point" (flag 41), and keeps saying it once too old; the docs forbid a "free
  lake" as well as a "safe ice" scene. No threshold; the warning is in the
  feature name, the docs, the manifest and both buttons.
- **Ice as `distance-sensor`** (cm): the core has no thickness category;
  `level-sensor` is a liquid depth.
- **Flow as `flow-sensor` in m³/s**: in the core since 5.3.2, hence
  `gladys_version: ">=5.3.2"`. The SDK 0.16.1 does not list the category yet:
  literals in `src/model.js`, added to the constants of the fake Gladys by
  `test/helpers/coreConstants.js`; a test compares them with the core clone.
- **Flags**: published: none, 1, 3, 99, 108, 109, 111, 115, 116. Left out: 4
  (possibly wrong), 101-107 (model), 2 and any other. Since November 2026 only
  none, 1, 2 (2 rows), 108, 115 and 116 were seen.
- **Too old**: the "day of the measurement" text says it on the device. The
  dashboard hides a number after 48 hours, but the scenes still read it.
- **Date next to the value**: the dashboard draws a number and its unit, nothing
  else, so the date cannot be on the same line. It is the second feature, on its
  own line; the docs ask to show both. Not put in a name: a name that changes
  would mark the device "to update" at each measurement.
- **Day to come after a restart**: the clock is late, nothing is published for the
  point until the next read. The gap with the server's clock is not kept in
  /data: a clock set right meanwhile would make it wrong.
- **Failures**: each table backs off alone (10 minutes doubling up to its
  interval); two tables in a row without an answer from the host (network, 5xx)
  end the round and the tables left wait too. Only a 429, or a 5xx with a
  Retry-After, pauses everything. Shown after 3 failures and 6 hours (values
  are daily); at once when no value is current. Not connected when no table of
  values has answered since the failing one started to fail: the tables read
  once a day must not hide an outage. Cost: a table failing alone may show "not
  connected" until the next read of another one.
- **Spreading**: up to 10 % added to each delay, drawn at each start.
- **/data unreadable**: the first read waits an hour (the last one is unknown).
- **House location** (`location: true`): only for the distances of the search,
  computed in the container; never stored nor logged. Refused: search by name.
- **No heartbeat, a refresh every 46 hours**: the core treats an identical state
  as a new one (`device.saveState.js`: a point in the history, scenes run), so a
  value it holds is not sent again, each day or at a reconnection; the SDK gives
  the last values of its database (`gladys.devices`). But the dashboard hides a
  number older than 48 hours (`device.get.js`) while an ice thickness is current
  for 14 days: still current and unchanged, it is refreshed every 46 hours with a
  `created_at`, which the core stores without running the scenes
  (`device.saveHistoricalState.js`). What remains: a history point per 46 hours.
  Two measurements in a row with the same number are one value: only the day
  changes.
- **ws 8.23.4** in the lock (the template has 8.21.1); `.github/workflows`
  untouched.

## Next patch

Next patch (finnish-lakes-r2): .catch on sendStates so that one exception never blocks publishing (n2); tell the user to update the device when N2000 comes after a local zero (n3); docs: a new measurement with the same number starts no scene (n1); text when the clock is over 7 days late (n4); lake name first in the ice device names (n5); tests for three guards (n6)
