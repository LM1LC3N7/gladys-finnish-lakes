# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.1] - 2027-01-01

### Added

- First version: the water level (in the height system N2000 when known), the
  flow, the surface water temperature and the ice thickness of up to 20
  measuring points of Finnish lakes and rivers, with the day of the
  measurement. Source: Finnish Environment Institute (Syke), CC BY 4.0.
- The ice thickness is never a safety advice. 0 cm means no ice or ice too weak
  to be measured: the names say so, and the day of the measurement says which.
- A value older than 3 days (14 days for the ice) is no longer published as
  current, and the device says so. A measurement is published once: it does not
  run the scenes again each day nor at a reconnection.
- The "Search points" button (by name, or the nearest to the house) and the
  "Test the points" button.

[Unreleased]: https://github.com/LM1LC3N7/gladys-finnish-lakes/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/LM1LC3N7/gladys-finnish-lakes/releases/tag/v0.1.1
