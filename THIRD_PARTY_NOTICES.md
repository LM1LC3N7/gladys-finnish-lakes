# Third-party notices

This integration is licensed under the Apache License 2.0 (see `LICENSE`).
It ports no third-party code. It reads public data, credited below.

## Finnish Environment Institute (Syke), Hydrology interface

The list of points, the height systems and the daily values come from the
hydrology interface (Hydrologiarajapinta) of the Finnish Environment Institute
(Syke), `https://rajapinnat.ymparisto.fi/api/Hydrologiarajapinta/`, open to
anyone without a key.

- **Licence of the data**: Creative Commons Attribution 4.0 International
  (**CC BY 4.0**, <https://creativecommons.org/licenses/by/4.0/>), as stated on
  <https://www.syke.fi/en/environmental-data/use-license-and-responsibilities>
  (read on 2027-01-01), which asks to name the licensor and the data.
- **Credit**: "Source: Finnish Environment Institute (Syke), Hydrology
  interface (Hydrologiarajapinta), CC BY 4.0", shown in the status, both
  buttons, the configuration screen, the documentation and the README.
- **Changes**: the integration selects the latest daily value of each point,
  leaves out the values flagged as possibly wrong or simulated, and converts
  the water levels to the height system shown, with the corrections Syke
  publishes.
- **No warranty**: Syke does not guarantee the data, used at the user's own
  risk. Neither does this integration: it is not a warning system, and the ice
  thickness is never a safety advice.
- **Names and marks**: "Syke" and its logo are names or marks of the Finnish
  Environment Institute. The licence covers the data, not the marks: no logo is
  used, and the name only credits the source. This is an unofficial
  integration, **not affiliated with, nor endorsed by, Syke**.
- No answer of the service is redistributed: the test fixtures are synthetic,
  built in `test/helpers/syke.js`.

## gladys-testkit

`test/kit/clock.mjs`, `test/kit/http.mjs` and `test/kit/util.mjs` are copied
from gladys-testkit (Apache License 2.0), the shared test bench of these
integrations. They are test files, not part of the image.
