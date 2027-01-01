# gladys-finnish-lakes

A [Gladys Assistant](https://gladysassistant.com) external integration: the
water level, the flow, the surface water temperature and the ice thickness of
up to 20 measuring points of Finnish lakes and rivers, from the open hydrology
interface of the Finnish Environment Institute.

**The ice thickness is never a safety advice**: one measurement at one place,
about every ten days. Never rely on it to go on the ice.

**Never tested by a Gladys installation with the real service yet.** Unofficial
integration, not affiliated with, nor endorsed by, Syke. Source: Finnish
Environment Institute (Syke), Hydrology interface (Hydrologiarajapinta),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), levels converted to
the height system shown. "Syke" is a name or mark of the Finnish Environment
Institute; no logo is used.

User guide: [English](docs/en.md) · [Français](docs/fr.md).

## How it works

```
index.js            the SDK, the /data store and the app, wired by src/wiring.js
src/wiring.js       the SDK handlers (Discovery, buttons, config, connection)
src/app.js          what is due, the reads, the devices and states, the status, the buttons
src/client.js       the OData calls (points, height systems, daily values) and the 429 pause
src/http.js         fetch: timeout, User-Agent, no redirection, bounded body
src/model.js        rows -> points, height systems, readings; Gladys devices and states
src/store.js        /data: an unreliable file handled safely, its content checked
src/config.js       the configuration, normalized
src/i18n.js         the status and button texts (en, fr)
src/constants.js    endpoints, pacing, bounds, the keys (forever)
```

- Each table of the service has its own schedule: levels and flows every 3 to
  24 hours (6 by default), water temperature and ice once a day, list of points
  and height systems once a week. A table that fails backs off alone.
- Every wait runs on the monotonic clock; the instant of each attempt is
  written to `/data` before the call, so a restart does not read sooner.
- A value is current for 3 days (levels, flows, temperature) or 14 days (ice),
  in Finnish calendar days, on the clock of the service (`Date` header).
- Needs Gladys 5.3.2 (the `flow-sensor` category, in m³/s).

## Development

```bash
npm install
npm test                                        # node --test, no network
npm run lint && npm run format:check
npm audit --omit=dev
npm run cover                                   # draws cover.png (no dependency)
npm run mutants                                 # mutation check of the guards (use memcap)
npx github:GladysAssistant/integration-store .  # store admission checks
```

The fixtures are synthetic (`test/helpers/syke.js`), shaped like the answers
seen on 2027-01-01: no answer of the service is redistributed. `test/kit/` is
copied from gladys-testkit (fake HTTP server, virtual and real clocks).

## Releasing

**Actions → Release → Run workflow** (patch / minor / major): bumps the
version in `package.json`, the lock and the manifest, rolls `CHANGELOG.md`,
tags, builds the multi-arch image to GHCR and publishes the GitHub Release.

A hand-pushed tag (`git tag v0.1.0 && git push --tags`) builds the same image
and Release, but touches no file: bump `version` in `package.json`, the lock
and the manifest (with its `docker_image` tag) and commit **before** tagging.

## License

Apache-2.0 ([LICENSE](LICENSE)). Data and test bench:
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
