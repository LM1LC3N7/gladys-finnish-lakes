# Finnish Lakes

> **The ice thickness is never a safety advice.** It is one measurement, at
> one place of the lake, made about every ten days and often entered a day or
> two later. The ice is thinner elsewhere (currents, inlets, springs, shores)
> and changes within hours. Never rely on this value, nor on a scene built on
> it, to go on the ice. Ask on the spot and measure.

> **Never tested by a Gladys installation with the real service yet.** The
> module itself was run by hand against the real service on 2027-01-01; its
> tests run against a fake service. Feedback is welcome on the Gladys forum.

This is not a flood warning system either: follow the official Finnish
warnings. Unofficial integration, not affiliated with, nor endorsed by, Syke.

Source of the data: **Finnish Environment Institute (Syke), Hydrology
interface (Hydrologiarajapinta)**, licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The water levels are
converted to the height system shown.

## What it does

In the data of Syke, each measuring **point** measures **one** thing. Each
point you choose becomes one device with two features: its value, and the day
of the measurement.

| Device                  | Value                                         | How often the source measures                         |
| ----------------------- | --------------------------------------------- | ----------------------------------------------------- |
| `Water level – …`       | cm, in the height system named in the feature | one value per day, refined during the day             |
| `Water flow – …`        | m³/s                                          | one value per day, refined during the day             |
| `Water temperature – …` | °C, at the surface                            | one value per day, mostly from spring to autumn       |
| `Ice thickness (…) – …` | cm, total thickness; 0 has two meanings       | about the 10th, 20th and 30th of the month, in winter |

On 2027-01-01 the source listed about 950 points for the level, 460 for the
flow, 50 for the ice and 36 for the water temperature. To follow several
things on one lake, choose several points.

**Height systems.** Many gauges count from a zero of their own. Syke gives the
correction to the national systems: the integration adds it and shows the
level in **N2000** (the current Finnish system), or else in N60, N43, NN or
LN, the older ones. The feature name says which: `Water level (cm, N2000)`.
Without any known correction, it is `Water level (cm, local gauge zero)`:
useful to follow the changes, not to compare two lakes. When the first answer
of Syke gives no system for a point, the integration asks again a day later
before it shows the level that way: such a point appears a day late. If Syke
later gives a better system, a new feature is added and the old one stops. A
lake at 76.21 m above sea level in N2000 shows 7621 cm.

**Day of the measurement** is a text: `2026-12-31`, with a note when needed:

- `(incomplete day)`: some measurements of that day are missing, often because
  the day is not over; the value may still change;
- `(measured: no ice at this point)`: 0 cm was really measured, at this point
  only;
- `(ice present, too weak to be measured)`: **there is ice**, too weak to
  measure. The source then writes 0, and the integration publishes **0 cm** (see
  below);
- `(too old, not current)`: see below.

### 0 cm of ice does not mean "no ice"

An ice thickness of 0 has **two meanings**: no ice at the point, or ice that is
there but too weak to be measured. The number is the same: only the "day of the
measurement" tells them apart. Gladys cannot erase a value, so the 0 is
published in the second case too: otherwise the last, thicker value would stay.

**Never build a "the lake is free of ice" scene, nor an "ice is safe" scene, on
this number**, whatever the threshold. "Thickness = 0" also runs when there is
ice.

### Always show the day next to the value

The dashboard shows a number without its date, and an ice thickness may be two
weeks old. In the "Devices" box, choose **both** features of the device: the
value and its "day of the measurement" (a text, on its own line). In the
message of a scene, add that text as well. Both lines carry the name of the
device; you can rename them in the box.

## Configuration

1. Install the integration from the Gladys store, open its configuration.
   Gladys asks whether it may know the location of your house (see Privacy).
2. Press **Search points**. Type a lake, a river or a town (`Kallavesi`,
   `Tampere`; accents are optional), or leave it empty to get the nearest
   points of each kind, sorted by distance from your house.
3. Copy the numbers into **Points**, separated by commas, e.g. `2230, 473`
   (20 at most).
4. **Read interval**: for the levels and the flows, 6 hours by default, 3 to
   24 hours.
5. Save, then open the **Discovery** tab and add the devices you want. A point
   that gave no value recently (the water temperature in winter, the ice in
   summer) appears there once it gives one.

The **Test the points** button shows the last value of every point and its
day. It reads the service only when a read is due anyway.

## When it reads

- Levels and flows: once per interval. Water temperature and ice: once a day.
  List of points and height systems: once a week. One call reads up to 15
  points of the same kind.
- Each installation adds up to 10 % to these delays, so that they do not all
  read together.
- The instant of each attempt is written to `/data` before the call: a restart,
  a reconnection to Gladys or a configuration saved again does not make it
  read sooner. A point added to the configuration is read at the next minute.
- A kind of data that fails is tried again after 10 minutes, then 20, 40...
  up to its usual interval; the others go on. After a "too many requests"
  (429), every call pauses for the time the service asks (1 minute to 6 hours).

## What is published, and what is not

- A value is current for **3 days** for the levels, the flows and the water
  temperature, and **14 days** for the ice, counted in Finnish calendar days.
  Past that, it is not published any more, and the "day of the measurement"
  says `(too old, not current)`. The dashboard shows "No recent value" instead
  of a number received more than 48 hours ago (default setting of Gladys), but
  Gladys keeps the last number, and a scene may still read it.
- A measurement is published once: neither each day nor after a reconnection.
  Only when a value is still current but about to be hidden by these 48 hours is
  it refreshed (every 46 hours): this adds a point to the history and does not
  run the scenes. If you made the "Time to expiry of a state" shorter in the
  settings of Gladys, "No recent value" may show between two refreshes.
- An empty field, a text, a value out of range or a day to come is unknown: it
  is not published as 0. A real 0 (0.0 °C) is. The one exception is the ice too
  weak to be measured, explained above.
- Values that Syke flags as possibly wrong, or computed by a model, are left
  out. Interpolated, estimated and second-device values are kept.
- An error page, an empty or a cut answer changes nothing to what is already
  known: the devices and their values stay.
- If the clock of the machine is late after a restart, so that a measurement
  seems to come from a day to come, nothing is published for that point until
  the next read, which brings the time of the service. The status says so.

## The status

"Connected" while at least one point has a current value and the service
answers. As the values are daily, a short failure is not shown; after 3
failures in a row and 6 hours, it is: "not connected" when nothing else has
answered since (the ice and the water temperature are read only once a day, so
they do not hide an outage of the levels). The status also lists the points
without a recent value, the unknown numbers, and the points that Syke withdrew
from its list: those are no longer read, and their device is kept.

## Limits

- 20 points at most.
- No forecast, no flood level, no snow on the ice.
- No scene trigger of its own: the features work with the usual Gladys
  triggers. Never build an "ice is safe" nor a "no more ice" scene on the
  thickness.
- If `/data` cannot be read (permissions, disk error), the file is not
  overwritten, it is read again every 10 seconds, and the first read of the
  service waits an hour. The status says so.

## Privacy

No account, no key. The calls carry only point numbers, a date and a
User-Agent naming the integration. The location of your house is used only
inside the integration, when you press "Search points", to compute the
distances: it is not sent to Syke, not logged and not stored. If you refuse to
share it, the search by name still works.

## Credits and marks

Data: Finnish Environment Institute (Syke), Hydrology interface
(Hydrologiarajapinta), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),
[terms](https://www.syke.fi/en/environmental-data/use-license-and-responsibilities).
Syke gives no guarantee on the data. "Syke" is a name or mark of the Finnish
Environment Institute; its logo is not used here. Unofficial integration, not
affiliated with, nor endorsed by, Syke. See `THIRD_PARTY_NOTICES.md`.
