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
| `Ice thickness – …`     | cm, total thickness                           | about the 10th, 20th and 30th of the month, in winter |

On 2027-01-01 the source listed about 950 points for the level, 460 for the
flow, 50 for the ice and 36 for the water temperature. To follow several
things on one lake, choose several points.

**Height systems.** Many gauges count from a zero of their own. Syke gives the
correction to the national systems: the integration adds it and shows the
level in **N2000** (the current Finnish system), or else in N60, N43, NN or
LN, the older ones. The feature name says which: `Water level (cm, N2000)`.
Without any known correction, it is `Water level (cm, local gauge zero)`:
useful to follow the changes, not to compare two lakes. A lake at 76.21 m
above sea level in N2000 shows 7621 cm.

**Day of the measurement** is a text: `2026-12-31`, with a note when needed:

- `(incomplete day)`: some measurements of that day are missing, often because
  the day is not over; the value may still change;
- `(ice too weak to be measured)`: there is ice, too weak to measure. The
  source then writes 0, and the integration publishes **0 cm**, so that an
  older, thicker value does not stay on the screen;
- `(too old, not current)`: see below.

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
  Past that, it is not published any more. Gladys keeps showing the last value
  it received: the "day of the measurement" then says `(too old, not
current)`.
- An empty field, a text, a value out of range or a day to come is unknown: it
  is not published as 0. A real 0 (0 cm of ice, 0.0 °C) is.
- Values that Syke flags as possibly wrong, or computed by a model, are left
  out. Interpolated, estimated and second-device values are kept.
- An error page, an empty or a cut answer changes nothing: the devices and
  their values stay.

## The status

"Connected" while at least one point has a current value and the service
answers. As the values are daily, a short failure is not shown; after 3
failures in a row and 6 hours, it is. The status also lists the points without
a recent value, the unknown numbers, and the points that Syke withdrew from its
list: those are no longer read, and their device is kept.

## Limits

- 20 points at most.
- No forecast, no flood level, no snow on the ice.
- No scene trigger of its own: the features work with the usual Gladys
  triggers. Do not build an "ice is safe" scene on the thickness.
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
