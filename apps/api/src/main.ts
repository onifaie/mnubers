import { createApp } from './bootstrap';
import { config } from './config';

createApp().then((app) => app.listen(config().PORT)).catch((e) => {
  console.error(e);
  process.exit(1);
});
