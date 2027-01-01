// -----------------------------------------------------------------------------
// The flow sensor of Gladys 5.3.2 (`flow-sensor`, m³/s), which the constants
// of the SDK 0.16.1 do not list yet: added before the fake Gladys of the SDK
// (lib/testing.js) reads them, so it checks the devices like the real core.
// Import this file BEFORE '@gladysassistant/integration-sdk/testing'. To be
// removed once the SDK knows the category.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
  DEVICE_FEATURE_UNITS,
} from '@gladysassistant/integration-sdk';

DEVICE_FEATURE_CATEGORIES.FLOW_SENSOR ??= 'flow-sensor';
DEVICE_FEATURE_TYPES.FLOW_SENSOR ??= { DECIMAL: 'decimal' };
DEVICE_FEATURE_UNITS.CUBIC_METER_PER_SECOND ??= 'cubic-meter-per-second';
