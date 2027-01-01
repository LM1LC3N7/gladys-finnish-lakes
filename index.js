// -----------------------------------------------------------------------------
// Entry point: the SDK, the /data store and the LakesApp (src/app.js), wired
// by src/wiring.js before connect().
//
// Environment variables provided by the Gladys supervisor, read by the SDK:
// GLADYS_HOST_API_URL, GLADYS_INTEGRATION_TOKEN, GLADYS_INTEGRATION_SELECTOR.
// -----------------------------------------------------------------------------

import { GladysIntegration, logger } from '@gladysassistant/integration-sdk';
import { LakesApp } from './src/app.js';
import { FileStore } from './src/store.js';
import { wire } from './src/wiring.js';

const gladys = new GladysIntegration();
// The pause (429), the instants of the last reads, the last values and
// the list of points are kept in /data, the one writable volume, so that a
// restart loop never reads faster.
const app = new LakesApp({ gladys, store: new FileStore({ dir: '/data', logger }) });
wire(gladys, app, logger);
gladys.handleShutdown(() => app.stop());

logger.info('Starting the Finnish lakes integration...');
gladys.connect().catch((err) => {
  logger.error('Initial connection failed', err);
  process.exit(1);
});
